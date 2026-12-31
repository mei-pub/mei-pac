import Foundation
import Network
import NetworkExtension
import os.log

/// MeiRoute macOS Transparent Proxy Provider (Proxifier-style, zero virtual NIC, no system proxy).
/// Intercepts outbound TCP flows and relays them through local MeiRoute Mihomo mixed-port (default 127.0.0.1:17890),
/// where Mihomo performs whitelist & PROCESS-NAME routing.
final class TransparentProxyProvider: NETransparentProxyProvider {
    private let logger = Logger(subsystem: "com.mei.route.transparent-proxy", category: "proxy")
    private var proxyHost: String = "127.0.0.1"
    private var proxyPort: UInt16 = 17890
    private let queue = DispatchQueue(label: "com.mei.route.transparent-proxy.queue", attributes: .concurrent)

    override func startProxy(options: [String: Any]? = nil, completionHandler: @escaping (Error?) -> Void) {
        if let port = options?["proxyPort"] as? UInt16, port > 0 {
            self.proxyPort = port
        }
        let settings = NETransparentProxyNetworkSettings(tunnelRemoteAddress: "127.0.0.1")
        let allTcpRule = NENetworkRule(
            remoteNetwork: nil,
            remotePrefix: 0,
            localNetwork: nil,
            localPrefix: 0,
            protocol: .TCP,
            direction: .outbound
        )
        settings.includedNetworkRules = [allTcpRule]
        setTunnelNetworkSettings(settings) { [weak self] error in
            if let error = error {
                self?.logger.error("Failed to apply transparent proxy settings: \(error.localizedDescription)")
            } else {
                self?.logger.info("MeiRoute transparent proxy started -> \(self?.proxyHost ?? "127.0.0.1"):\(self?.proxyPort ?? 17890)")
            }
            completionHandler(error)
        }
    }

    override func stopProxy(with reason: NEProviderStopReason, completionHandler: @escaping () -> Void) {
        logger.info("Stopping MeiRoute transparent proxy, reason: \(reason.rawValue)")
        completionHandler()
    }

    override func handleNewFlow(_ flow: NEAppProxyFlow) -> Bool {
        // Avoid proxying MeiRoute / Mihomo itself to prevent routing loops.
        if let signingId = flow.metaData.sourceAppSigningIdentifier as String?,
           signingId.hasPrefix("com.mei.route") || signingId.hasPrefix("com.mei.pac") {
            return false
        }

        guard let tcpFlow = flow as? NEAppProxyTCPFlow,
              let remoteEndpoint = tcpFlow.remoteEndpoint as? NWHostEndpoint else {
            return false
        }

        let host = remoteEndpoint.hostname
        if host == "127.0.0.1" || host == "::1" || host == "localhost"
            || host.hasPrefix("10.") || host.hasPrefix("192.168.") || host.hasPrefix("169.254.") {
            return false
        }

        guard let remotePort = UInt16(remoteEndpoint.port) else {
            return false
        }

        let relay = Socks5FlowRelay(
            flow: tcpFlow,
            targetHost: host,
            targetPort: remotePort,
            proxyHost: proxyHost,
            proxyPort: proxyPort,
            queue: queue
        )
        relay.start()
        return true
    }
}

private final class Socks5FlowRelay {
    private let flow: NEAppProxyTCPFlow
    private let targetHost: String
    private let targetPort: UInt16
    private let proxyHost: String
    private let proxyPort: UInt16
    private let queue: DispatchQueue
    private var connection: NWConnection?

    init(
        flow: NEAppProxyTCPFlow,
        targetHost: String,
        targetPort: UInt16,
        proxyHost: String,
        proxyPort: UInt16,
        queue: DispatchQueue
    ) {
        self.flow = flow
        self.targetHost = targetHost
        self.targetPort = targetPort
        self.proxyHost = proxyHost
        self.proxyPort = proxyPort
        self.queue = queue
    }

    func start() {
        guard let port = NWEndpoint.Port(rawValue: proxyPort) else {
            flow.closeReadWithError(nil)
            flow.closeWriteWithError(nil)
            return
        }
        let conn = NWConnection(host: NWEndpoint.Host(proxyHost), port: port, using: .tcp)
        self.connection = conn
        conn.stateUpdateHandler = { [weak self] state in
            guard let self = self else { return }
            switch state {
            case .ready:
                self.performSocks5Handshake()
            case .failed(let err):
                self.closeAll(error: err)
            case .cancelled:
                self.closeAll(error: nil)
            default:
                break
            }
        }
        conn.start(queue: queue)
    }

    private func performSocks5Handshake() {
        guard let conn = connection else { return }
        // SOCKS5 greeting: version 5, 1 auth method (no auth = 0x00)
        conn.send(content: Data([0x05, 0x01, 0x00]), completion: .contentProcessed { [weak self] err in
            if let err = err {
                self?.closeAll(error: err)
                return
            }
            conn.receive(minimumIncompleteLength: 2, maximumLength: 2) { [weak self] data, _, _, err in
                guard let self = self, err == nil, let data = data, data.count == 2, data[0] == 0x05, data[1] == 0x00 else {
                    self?.closeAll(error: err)
                    return
                }
                self.sendSocks5Connect()
            }
        })
    }

    private func sendSocks5Connect() {
        guard let conn = connection else { return }
        let hostBytes = Array(targetHost.utf8)
        guard hostBytes.count <= 255 else {
            closeAll(error: nil)
            return
        }
        var req = Data([0x05, 0x01, 0x00, 0x03, UInt8(hostBytes.count)])
        req.append(contentsOf: hostBytes)
        req.append(UInt8((targetPort >> 8) & 0xFF))
        req.append(UInt8(targetPort & 0xFF))

        conn.send(content: req, completion: .contentProcessed { [weak self] err in
            if let err = err {
                self?.closeAll(error: err)
                return
            }
            conn.receive(minimumIncompleteLength: 4, maximumLength: 262) { [weak self] data, _, _, err in
                guard let self = self, err == nil, let data = data, data.count >= 4, data[0] == 0x05, data[1] == 0x00 else {
                    self?.closeAll(error: err)
                    return
                }
                self.flow.open(withLocalEndpoint: nil) { [weak self] openErr in
                    if let openErr = openErr {
                        self?.closeAll(error: openErr)
                        return
                    }
                    self?.pumpFlowToProxy()
                    self?.pumpProxyToFlow()
                }
            }
        })
    }

    private func pumpFlowToProxy() {
        flow.readData { [weak self] data, err in
            guard let self = self, let conn = self.connection else { return }
            if let err = err {
                self.closeAll(error: err)
                return
            }
            guard let data = data, !data.isEmpty else {
                self.closeAll(error: nil)
                return
            }
            conn.send(content: data, completion: .contentProcessed { [weak self] sendErr in
                if let sendErr = sendErr {
                    self?.closeAll(error: sendErr)
                } else {
                    self?.pumpFlowToProxy()
                }
            })
        }
    }

    private func pumpProxyToFlow() {
        connection?.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, err in
            guard let self = self else { return }
            if let err = err {
                self.closeAll(error: err)
                return
            }
            if let data = data, !data.isEmpty {
                self.flow.write(data) { [weak self] writeErr in
                    if let writeErr = writeErr {
                        self?.closeAll(error: writeErr)
                    } else if isComplete {
                        self?.closeAll(error: nil)
                    } else {
                        self?.pumpProxyToFlow()
                    }
                }
            } else if isComplete {
                self.closeAll(error: nil)
            }
        }
    }

    private func closeAll(error: Error?) {
        connection?.cancel()
        connection = nil
        flow.closeReadWithError(error)
        flow.closeWriteWithError(error)
    }
}
