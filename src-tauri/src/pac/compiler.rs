use crate::model::{
    AppGroup, DiscoveryMode, ExternalPortConfig, ProxyMode, ProxyProtocol, RuleAction, RuleItem,
    RuleType,
};
use ipnet::IpNet;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProxyTarget {
    pub id: String,
    pub protocol: ProxyProtocol,
    pub host: String,
    pub port: u16,
}

impl ProxyTarget {
    pub fn to_pac_directive(&self) -> String {
        match self.protocol {
            ProxyProtocol::Http => format!("PROXY {}:{}", self.host, self.port),
            ProxyProtocol::Socks5 => format!("SOCKS5 {}:{}", self.host, self.port),
        }
    }

    pub fn from_external_port(port: &ExternalPortConfig) -> Self {
        Self {
            id: port.id.clone(),
            protocol: port.protocol,
            host: port.host.clone(),
            port: port.port,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiagnosticState {
    pub mode: DiscoveryMode,
    pub observer_port: u16,
}

impl DiagnosticState {
    pub fn observer_directive(&self) -> String {
        format!("PROXY 127.0.0.1:{}; DIRECT", self.observer_port)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PacCompileInput {
    pub proxy_mode: ProxyMode,
    pub default_target: ProxyTarget,
    #[serde(default)]
    pub targets: BTreeMap<String, ProxyTarget>,
    #[serde(default)]
    pub groups: Vec<AppGroup>,
    #[serde(default)]
    pub diagnostic: Option<DiagnosticState>,
}

pub(crate) fn normalize_domain(pattern: &str) -> String {
    pattern
        .trim()
        .trim_start_matches('.')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

pub(crate) fn parse_ip_cidr(pattern: &str) -> Option<IpNet> {
    let trimmed = pattern.trim();
    if let Ok(net) = trimmed.parse::<IpNet>() {
        return Some(net.trunc());
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return Some(IpNet::from(ip));
    }
    None
}

pub(crate) fn url_pattern_to_regex_source(pattern: &str) -> String {
    let trimmed = pattern.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('/') && trimmed.ends_with('/') {
        return trimmed[1..trimmed.len() - 1].to_string();
    }

    let mut out = String::with_capacity(trimmed.len() + 8);
    out.push('^');
    for ch in trimmed.chars() {
        match ch {
            '*' => out.push_str(".*"),
            '?' => out.push('.'),
            '.' | '+' | '(' | ')' | '|' | '^' | '$' | '{' | '}' | '[' | ']' | '\\' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out.push('$');
    out
}

pub(crate) fn is_lan_or_loopback_host(host: &str) -> bool {
    let normalized = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();

    if normalized.is_empty() {
        return true;
    }

    if normalized == "localhost"
        || normalized.ends_with(".localhost")
        || normalized.ends_with(".local")
    {
        return true;
    }

    if !normalized.contains('.') && !normalized.contains(':') {
        return true;
    }

    if let Ok(ip) = normalized.parse::<IpAddr>() {
        return is_lan_or_loopback_ip(ip);
    }

    false
}

pub(crate) fn is_lan_or_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_lan_or_loopback_v4(v4),
        IpAddr::V6(v6) => is_lan_or_loopback_v6(v6),
    }
}

fn is_lan_or_loopback_v4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_unspecified()
        || octets[0] == 0
        // CGNAT 100.64.0.0/10
        || (octets[0] == 100 && (octets[1] & 0b1100_0000) == 64)
}

fn is_lan_or_loopback_v6(ip: Ipv6Addr) -> bool {
    let seg0 = ip.segments()[0];
    ip.is_loopback()
        || ip.is_unspecified()
        // Unique local fc00::/7
        || (seg0 & 0xfe00) == 0xfc00
        // Link-local fe80::/10
        || (seg0 & 0xffc0) == 0xfe80
}

pub(crate) fn resolve_rule_directive(
    input: &PacCompileInput,
    group: &AppGroup,
    rule: &RuleItem,
) -> String {
    if rule.action == RuleAction::Direct {
        return "DIRECT".to_string();
    }
    let target_id = rule.target_id.as_deref().or(group.target_id.as_deref());
    if let Some(id) = target_id {
        if let Some(target) = input.targets.get(id) {
            return target.to_pac_directive();
        }
    }
    input.default_target.to_pac_directive()
}

pub(crate) struct CompiledRuleSet {
    pub direct_exact: Vec<(String, String)>,            // (domain, rule_id)
    pub direct_suffix: Vec<(String, String)>,           // (suffix, rule_id), sorted longest-first
    pub direct_cidrs: Vec<(IpNet, String)>,             // (net, rule_id), sorted most-specific first
    pub direct_url_patterns: Vec<(String, String)>,     // (regex_source, rule_id)
    pub proxy_exact: Vec<(String, String, String)>,     // (domain, directive, rule_id)
    pub proxy_suffix: Vec<(String, String, String)>,    // (suffix, directive, rule_id), sorted longest-first
    pub proxy_cidrs: Vec<(IpNet, String, String)>,      // (net, directive, rule_id), sorted most-specific first
    pub proxy_url_patterns: Vec<(String, String, String)>, // (regex_source, directive, rule_id)
}

pub(crate) fn collect_compiled_rules(input: &PacCompileInput) -> CompiledRuleSet {
    let mut direct_exact = Vec::new();
    let mut seen_direct_exact = HashSet::new();
    let mut direct_suffix = Vec::new();
    let mut direct_cidrs = Vec::new();
    let mut direct_url_patterns = Vec::new();

    let mut proxy_exact = Vec::new();
    let mut seen_proxy_exact = HashSet::new();
    let mut proxy_suffix = Vec::new();
    let mut proxy_cidrs = Vec::new();
    let mut proxy_url_patterns = Vec::new();

    for group in &input.groups {
        if !group.enabled {
            continue;
        }
        for rule in &group.rules {
            if !rule.enabled {
                continue;
            }
            let directive = resolve_rule_directive(input, group, rule);
            match (rule.action, rule.rule_type) {
                (RuleAction::Direct, RuleType::DomainExact) => {
                    let domain = normalize_domain(&rule.pattern);
                    if !domain.is_empty() && seen_direct_exact.insert(domain.clone()) {
                        direct_exact.push((domain, rule.id.clone()));
                    }
                }
                (RuleAction::Direct, RuleType::DomainSuffix) => {
                    let suffix = normalize_domain(&rule.pattern);
                    if !suffix.is_empty() {
                        direct_suffix.push((suffix, rule.id.clone()));
                    }
                }
                (RuleAction::Direct, RuleType::IpCidr) => {
                    if let Some(net) = parse_ip_cidr(&rule.pattern) {
                        direct_cidrs.push((net, rule.id.clone()));
                    }
                }
                (RuleAction::Direct, RuleType::UrlPattern) => {
                    let trimmed = rule.pattern.trim();
                    if !trimmed.is_empty() {
                        let regex_src = url_pattern_to_regex_source(trimmed);
                        if Regex::new(&regex_src).is_ok() {
                            direct_url_patterns.push((regex_src, rule.id.clone()));
                        }
                    }
                }
                (RuleAction::Proxy, RuleType::DomainExact) => {
                    let domain = normalize_domain(&rule.pattern);
                    if !domain.is_empty() && seen_proxy_exact.insert(domain.clone()) {
                        proxy_exact.push((domain, directive, rule.id.clone()));
                    }
                }
                (RuleAction::Proxy, RuleType::DomainSuffix) => {
                    let suffix = normalize_domain(&rule.pattern);
                    if !suffix.is_empty() {
                        proxy_suffix.push((suffix, directive, rule.id.clone()));
                    }
                }
                (RuleAction::Proxy, RuleType::IpCidr) => {
                    if let Some(net) = parse_ip_cidr(&rule.pattern) {
                        proxy_cidrs.push((net, directive, rule.id.clone()));
                    }
                }
                (RuleAction::Proxy, RuleType::UrlPattern) => {
                    let trimmed = rule.pattern.trim();
                    if !trimmed.is_empty() {
                        let regex_src = url_pattern_to_regex_source(trimmed);
                        if Regex::new(&regex_src).is_ok() {
                            proxy_url_patterns.push((regex_src, directive, rule.id.clone()));
                        }
                    }
                }
                (_, RuleType::ProcessName) => {
                    // Process-level rules are handled by Mihomo TUN / transparent proxy, not PAC.
                }
            }
        }
    }

    // Most-specific suffix first (longest suffix first, then lexicographical for determinism)
    direct_suffix.sort_by(|a, b| b.0.len().cmp(&a.0.len()).then_with(|| a.0.cmp(&b.0)));
    proxy_suffix.sort_by(|a, b| b.0.len().cmp(&a.0.len()).then_with(|| a.0.cmp(&b.0)));

    // Most-specific CIDR first (highest prefix_len first)
    direct_cidrs.sort_by(|a, b| {
        b.0.prefix_len()
            .cmp(&a.0.prefix_len())
            .then_with(|| a.0.to_string().cmp(&b.0.to_string()))
    });
    proxy_cidrs.sort_by(|a, b| {
        b.0.prefix_len()
            .cmp(&a.0.prefix_len())
            .then_with(|| a.0.to_string().cmp(&b.0.to_string()))
    });

    CompiledRuleSet {
        direct_exact,
        direct_suffix,
        direct_cidrs,
        direct_url_patterns,
        proxy_exact,
        proxy_suffix,
        proxy_cidrs,
        proxy_url_patterns,
    }
}

fn js_str(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string())
}

fn ipv4_net_to_u32_mask(net: ipnet::Ipv4Net) -> (u32, u32) {
    let net_u32 = u32::from(net.network());
    let mask_u32 = u32::from(net.netmask());
    (net_u32, mask_u32)
}

const JS_HELPERS: &str = r#"// Generated by Mei-PAC (whitelist-first, non-blocking PAC)
function matchSuffix(h, s) {
  return h === s || (h.length > s.length && h.slice(-(s.length + 1)) === "." + s);
}

function isIpv4Literal(h) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    return false;
  }
  var p = h.split(".");
  for (var i = 0; i < 4; i++) {
    var n = parseInt(p[i], 10);
    if (n < 0 || n > 255) {
      return false;
    }
  }
  return true;
}

function ipv4ToInt(h) {
  var p = h.split(".");
  return (((parseInt(p[0], 10) << 24) |
           (parseInt(p[1], 10) << 16) |
           (parseInt(p[2], 10) << 8) |
            parseInt(p[3], 10)) >>> 0);
}

function matchIpv4Cidr(ipInt, netInt, mask) {
  return ((ipInt & mask) >>> 0) === netInt;
}

function isLanOrLoopback(h) {
  if (!h || h === "localhost" || matchSuffix(h, "localhost") || matchSuffix(h, "local")) {
    return true;
  }
  if (h.indexOf(".") === -1 && h.indexOf(":") === -1) {
    return true;
  }
  if (h.indexOf(":") !== -1) {
    if (h === "::1" || h === "::" || /^fe[89ab][0-9a-f]:/.test(h) || /^f[cd][0-9a-f]{2}:/.test(h)) {
      return true;
    }
  }
  if (isIpv4Literal(h)) {
    var ip = ipv4ToInt(h);
    if (matchIpv4Cidr(ip, 2130706432, 4278190080)) return true; // 127.0.0.0/8
    if (matchIpv4Cidr(ip, 167772160, 4278190080)) return true;  // 10.0.0.0/8
    if (matchIpv4Cidr(ip, 2886729728, 4293918720)) return true; // 172.16.0.0/12
    if (matchIpv4Cidr(ip, 3232235520, 4294901760)) return true; // 192.168.0.0/16
    if (matchIpv4Cidr(ip, 2851995648, 4294901760)) return true; // 169.254.0.0/16
    if (matchIpv4Cidr(ip, 1681915904, 4290772992)) return true; // 100.64.0.0/10
    if (matchIpv4Cidr(ip, 0, 4278190080)) return true;          // 0.0.0.0/8
  }
  return false;
}
"#;

pub fn compile_pac(input: &PacCompileInput) -> String {
    // Diagnostic FullDirect mode: ignore whitelist, route all non-LAN traffic to observer port
    if let Some(diag) = &input.diagnostic {
        if diag.mode == DiscoveryMode::FullDirect {
            let observer = js_str(&diag.observer_directive());
            return format!(
                "{helpers}\nfunction FindProxyForURL(url, host) {{\n  var h = (host || \"\").toLowerCase().replace(/^\\[|\\]$/g, \"\").replace(/\\.$/, \"\");\n  if (isLanOrLoopback(h)) {{ return \"DIRECT\"; }}\n  return {observer};\n}}\n",
                helpers = JS_HELPERS,
                observer = observer
            );
        }
    }

    // Normal Direct mode (only when diagnostic mode is not active)
    if input.diagnostic.is_none() && input.proxy_mode == ProxyMode::Direct {
        return "// Generated by Mei-PAC (direct mode)\nfunction FindProxyForURL(url, host) {\n  return \"DIRECT\";\n}\n".to_string();
    }

    // Normal Global mode (only when diagnostic mode is not active)
    if input.diagnostic.is_none() && input.proxy_mode == ProxyMode::Global {
        let default_dir = js_str(&input.default_target.to_pac_directive());
        return format!(
            "{helpers}\nfunction FindProxyForURL(url, host) {{\n  var h = (host || \"\").toLowerCase().replace(/^\\[|\\]$/g, \"\").replace(/\\.$/, \"\");\n  if (isLanOrLoopback(h)) {{ return \"DIRECT\"; }}\n  return {default_dir};\n}}\n",
            helpers = JS_HELPERS,
            default_dir = default_dir
        );
    }

    // Whitelist mode OR Diagnostic Incremental mode
    let rules = collect_compiled_rules(input);
    let fallback_directive = match &input.diagnostic {
        Some(diag) if diag.mode == DiscoveryMode::Incremental => diag.observer_directive(),
        _ => "DIRECT".to_string(),
    };

    let mut out = String::with_capacity(4096);
    out.push_str(JS_HELPERS);
    out.push('\n');

    out.push_str("function FindProxyForURL(url, host) {\n");
    out.push_str("  var h = (host || \"\").toLowerCase().replace(/^\\[|\\]$/g, \"\").replace(/\\.$/, \"\");\n");
    out.push_str("  var u = url || \"\";\n");

    // 1. LAN / loopback bypass
    out.push_str("  if (isLanOrLoopback(h)) { return \"DIRECT\"; }\n");

    // 2. Direct exceptions (exact -> suffix -> CIDR -> URL pattern)
    if !rules.direct_exact.is_empty() {
        out.push_str("  var DIRECT_EXACT = {");
        for (idx, (domain, _)) in rules.direct_exact.iter().enumerate() {
            if idx > 0 {
                out.push_str(", ");
            }
            out.push_str(&format!("{}: 1", js_str(domain)));
        }
        out.push_str("};\n");
        out.push_str("  if (DIRECT_EXACT[h]) { return \"DIRECT\"; }\n");
    }

    if !rules.direct_suffix.is_empty() {
        out.push_str("  var DIRECT_SUFFIXES = [");
        for (idx, (suffix, _)) in rules.direct_suffix.iter().enumerate() {
            if idx > 0 {
                out.push_str(", ");
            }
            out.push_str(&js_str(suffix));
        }
        out.push_str("];\n");
        out.push_str("  for (var di = 0; di < DIRECT_SUFFIXES.length; di++) {\n");
        out.push_str("    if (matchSuffix(h, DIRECT_SUFFIXES[di])) { return \"DIRECT\"; }\n");
        out.push_str("  }\n");
    }

    let direct_v4_cidrs: Vec<_> = rules
        .direct_cidrs
        .iter()
        .filter_map(|(net, _)| match net {
            IpNet::V4(v4) => Some(*v4),
            IpNet::V6(_) => None,
        })
        .collect();
    if !direct_v4_cidrs.is_empty() {
        out.push_str("  if (isIpv4Literal(h)) {\n");
        out.push_str("    var dip = ipv4ToInt(h);\n");
        for v4 in &direct_v4_cidrs {
            let (net_u32, mask_u32) = ipv4_net_to_u32_mask(*v4);
            out.push_str(&format!(
                "    if (matchIpv4Cidr(dip, {}, {})) {{ return \"DIRECT\"; }} // {}\n",
                net_u32, mask_u32, v4
            ));
        }
        out.push_str("  }\n");
    }

    if !rules.direct_url_patterns.is_empty() {
        out.push_str("  var DIRECT_URLS = [");
        for (idx, (regex_src, _)) in rules.direct_url_patterns.iter().enumerate() {
            if idx > 0 {
                out.push_str(", ");
            }
            out.push_str(&format!("new RegExp({})", js_str(regex_src)));
        }
        out.push_str("];\n");
        out.push_str("  for (var du = 0; du < DIRECT_URLS.length; du++) {\n");
        out.push_str("    if (DIRECT_URLS[du].test(u)) { return \"DIRECT\"; }\n");
        out.push_str("  }\n");
    }

    // 3. Exact proxy domains
    if !rules.proxy_exact.is_empty() {
        out.push_str("  var EXACT_PROXY = {");
        for (idx, (domain, directive, _)) in rules.proxy_exact.iter().enumerate() {
            if idx > 0 {
                out.push_str(", ");
            }
            out.push_str(&format!("{}: {}", js_str(domain), js_str(directive)));
        }
        out.push_str("};\n");
        out.push_str("  if (EXACT_PROXY[h]) { return EXACT_PROXY[h]; }\n");
    }

    // 4. Most-specific proxy domain suffixes
    if !rules.proxy_suffix.is_empty() {
        out.push_str("  var SUFFIX_PROXY = [");
        for (idx, (suffix, directive, _)) in rules.proxy_suffix.iter().enumerate() {
            if idx > 0 {
                out.push_str(", ");
            }
            out.push_str(&format!("[{}, {}]", js_str(suffix), js_str(directive)));
        }
        out.push_str("];\n");
        out.push_str("  for (var si = 0; si < SUFFIX_PROXY.length; si++) {\n");
        out.push_str("    if (matchSuffix(h, SUFFIX_PROXY[si][0])) { return SUFFIX_PROXY[si][1]; }\n");
        out.push_str("  }\n");
    }

    // 5. Literal IP / CIDR proxy rules (IPv4 bitmask without any DNS call)
    let proxy_v4_cidrs: Vec<_> = rules
        .proxy_cidrs
        .iter()
        .filter_map(|(net, directive, _)| match net {
            IpNet::V4(v4) => Some((*v4, directive.as_str())),
            IpNet::V6(_) => None,
        })
        .collect();
    if !proxy_v4_cidrs.is_empty() {
        out.push_str("  if (isIpv4Literal(h)) {\n");
        out.push_str("    var pip = ipv4ToInt(h);\n");
        for (v4, directive) in &proxy_v4_cidrs {
            let (net_u32, mask_u32) = ipv4_net_to_u32_mask(*v4);
            out.push_str(&format!(
                "    if (matchIpv4Cidr(pip, {}, {})) {{ return {}; }} // {}\n",
                net_u32,
                mask_u32,
                js_str(directive),
                v4
            ));
        }
        out.push_str("  }\n");
    }

    // 6. Proxy URL patterns
    if !rules.proxy_url_patterns.is_empty() {
        out.push_str("  var URL_PROXY = [");
        for (idx, (regex_src, directive, _)) in rules.proxy_url_patterns.iter().enumerate() {
            if idx > 0 {
                out.push_str(", ");
            }
            out.push_str(&format!(
                "[new RegExp({}), {}]",
                js_str(regex_src),
                js_str(directive)
            ));
        }
        out.push_str("];\n");
        out.push_str("  for (var ui = 0; ui < URL_PROXY.length; ui++) {\n");
        out.push_str("    if (URL_PROXY[ui][0].test(u)) { return URL_PROXY[ui][1]; }\n");
        out.push_str("  }\n");
    }

    // 7. Fallback
    out.push_str(&format!("  return {};\n", js_str(&fallback_directive)));
    out.push_str("}\n");

    out
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PacPreviewRule {
    pub group_name: String,
    pub rule_type: RuleType,
    pub pattern: String,
    pub action: RuleAction,
    pub target_directive: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PacPreviewStage {
    pub id: String,
    pub order: usize,
    pub title: String,
    pub description: String,
    pub action_summary: String,
    pub rules: Vec<PacPreviewRule>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PacStructuredPreview {
    pub proxy_mode: ProxyMode,
    pub diagnostic_mode: Option<DiscoveryMode>,
    pub default_directive: String,
    pub fallback_directive: String,
    pub total_rules: usize,
    pub stages: Vec<PacPreviewStage>,
}

fn lan_bypass_stage(order: usize) -> PacPreviewStage {
    PacPreviewStage {
        id: "lan_bypass".to_string(),
        order,
        title: "局域网与回环直连".to_string(),
        description: "本机回环、单标签主机名、.local 及私网 IPv4/IPv6 段始终直连，零 DNS 阻塞。"
            .to_string(),
        action_summary: "DIRECT".to_string(),
        rules: vec![
            PacPreviewRule {
                group_name: "内置系统保护".to_string(),
                rule_type: RuleType::DomainSuffix,
                pattern: "localhost / *.local".to_string(),
                action: RuleAction::Direct,
                target_directive: "DIRECT".to_string(),
            },
            PacPreviewRule {
                group_name: "内置系统保护".to_string(),
                rule_type: RuleType::IpCidr,
                pattern: "127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16".to_string(),
                action: RuleAction::Direct,
                target_directive: "DIRECT".to_string(),
            },
            PacPreviewRule {
                group_name: "内置系统保护".to_string(),
                rule_type: RuleType::IpCidr,
                pattern: "::1, fc00::/7, fe80::/10".to_string(),
                action: RuleAction::Direct,
                target_directive: "DIRECT".to_string(),
            },
        ],
    }
}

pub fn build_structured_preview(input: &PacCompileInput) -> PacStructuredPreview {
    let default_directive = input.default_target.to_pac_directive();
    let diagnostic_mode = input.diagnostic.as_ref().map(|d| d.mode);

    // Diagnostic FullDirect mode
    if let Some(diag) = &input.diagnostic {
        if diag.mode == DiscoveryMode::FullDirect {
            let obs = diag.observer_directive();
            return PacStructuredPreview {
                proxy_mode: input.proxy_mode,
                diagnostic_mode,
                default_directive,
                fallback_directive: obs.clone(),
                total_rules: 0,
                stages: vec![
                    lan_bypass_stage(1),
                    PacPreviewStage {
                        id: "fallback".to_string(),
                        order: 2,
                        title: "全量发现观察兜底".to_string(),
                        description: "全量发现模式下绕过现有白名单，将全部外网连接送入本地观察端口。"
                            .to_string(),
                        action_summary: obs,
                        rules: Vec::new(),
                    },
                ],
            };
        }
    }

    // Normal Direct mode
    if input.diagnostic.is_none() && input.proxy_mode == ProxyMode::Direct {
        return PacStructuredPreview {
            proxy_mode: input.proxy_mode,
            diagnostic_mode: None,
            default_directive,
            fallback_directive: "DIRECT".to_string(),
            total_rules: 0,
            stages: vec![PacPreviewStage {
                id: "fallback".to_string(),
                order: 1,
                title: "直连暂停模式".to_string(),
                description: "当前处于直连暂停模式，所有请求均直接放行，不经过代理。".to_string(),
                action_summary: "DIRECT".to_string(),
                rules: Vec::new(),
            }],
        };
    }

    // Normal Global mode
    if input.diagnostic.is_none() && input.proxy_mode == ProxyMode::Global {
        return PacStructuredPreview {
            proxy_mode: input.proxy_mode,
            diagnostic_mode: None,
            default_directive: default_directive.clone(),
            fallback_directive: default_directive.clone(),
            total_rules: 0,
            stages: vec![
                lan_bypass_stage(1),
                PacPreviewStage {
                    id: "fallback".to_string(),
                    order: 2,
                    title: "全局代理兜底".to_string(),
                    description: "除局域网与回环地址外，其余全部流量统一转发至默认代理出口。"
                        .to_string(),
                    action_summary: default_directive,
                    rules: Vec::new(),
                },
            ],
        };
    }

    // Whitelist mode OR Diagnostic Incremental mode
    let mut direct_exact: Vec<PacPreviewRule> = Vec::new();
    let mut seen_direct_exact = HashSet::new();
    let mut direct_suffix: Vec<PacPreviewRule> = Vec::new();
    let mut direct_cidrs: Vec<(IpNet, PacPreviewRule)> = Vec::new();
    let mut direct_urls: Vec<PacPreviewRule> = Vec::new();

    let mut proxy_exact: Vec<PacPreviewRule> = Vec::new();
    let mut seen_proxy_exact = HashSet::new();
    let mut proxy_suffix: Vec<PacPreviewRule> = Vec::new();
    let mut proxy_cidrs: Vec<(IpNet, PacPreviewRule)> = Vec::new();
    let mut proxy_urls: Vec<PacPreviewRule> = Vec::new();

    for group in &input.groups {
        if !group.enabled {
            continue;
        }
        for rule in &group.rules {
            if !rule.enabled {
                continue;
            }
            let directive = resolve_rule_directive(input, group, rule);
            match (rule.action, rule.rule_type) {
                (RuleAction::Direct, RuleType::DomainExact) => {
                    let domain = normalize_domain(&rule.pattern);
                    if !domain.is_empty() && seen_direct_exact.insert(domain.clone()) {
                        direct_exact.push(PacPreviewRule {
                            group_name: group.name.clone(),
                            rule_type: RuleType::DomainExact,
                            pattern: domain,
                            action: RuleAction::Direct,
                            target_directive: "DIRECT".to_string(),
                        });
                    }
                }
                (RuleAction::Direct, RuleType::DomainSuffix) => {
                    let suffix = normalize_domain(&rule.pattern);
                    if !suffix.is_empty() {
                        direct_suffix.push(PacPreviewRule {
                            group_name: group.name.clone(),
                            rule_type: RuleType::DomainSuffix,
                            pattern: suffix,
                            action: RuleAction::Direct,
                            target_directive: "DIRECT".to_string(),
                        });
                    }
                }
                (RuleAction::Direct, RuleType::IpCidr) => {
                    if let Some(net) = parse_ip_cidr(&rule.pattern) {
                        direct_cidrs.push((
                            net,
                            PacPreviewRule {
                                group_name: group.name.clone(),
                                rule_type: RuleType::IpCidr,
                                pattern: net.to_string(),
                                action: RuleAction::Direct,
                                target_directive: "DIRECT".to_string(),
                            },
                        ));
                    }
                }
                (RuleAction::Direct, RuleType::UrlPattern) => {
                    let trimmed = rule.pattern.trim();
                    if !trimmed.is_empty()
                        && Regex::new(&url_pattern_to_regex_source(trimmed)).is_ok()
                    {
                        direct_urls.push(PacPreviewRule {
                            group_name: group.name.clone(),
                            rule_type: RuleType::UrlPattern,
                            pattern: trimmed.to_string(),
                            action: RuleAction::Direct,
                            target_directive: "DIRECT".to_string(),
                        });
                    }
                }
                (RuleAction::Proxy, RuleType::DomainExact) => {
                    let domain = normalize_domain(&rule.pattern);
                    if !domain.is_empty() && seen_proxy_exact.insert(domain.clone()) {
                        proxy_exact.push(PacPreviewRule {
                            group_name: group.name.clone(),
                            rule_type: RuleType::DomainExact,
                            pattern: domain,
                            action: RuleAction::Proxy,
                            target_directive: directive,
                        });
                    }
                }
                (RuleAction::Proxy, RuleType::DomainSuffix) => {
                    let suffix = normalize_domain(&rule.pattern);
                    if !suffix.is_empty() {
                        proxy_suffix.push(PacPreviewRule {
                            group_name: group.name.clone(),
                            rule_type: RuleType::DomainSuffix,
                            pattern: suffix,
                            action: RuleAction::Proxy,
                            target_directive: directive,
                        });
                    }
                }
                (RuleAction::Proxy, RuleType::IpCidr) => {
                    if let Some(net) = parse_ip_cidr(&rule.pattern) {
                        proxy_cidrs.push((
                            net,
                            PacPreviewRule {
                                group_name: group.name.clone(),
                                rule_type: RuleType::IpCidr,
                                pattern: net.to_string(),
                                action: RuleAction::Proxy,
                                target_directive: directive,
                            },
                        ));
                    }
                }
                (RuleAction::Proxy, RuleType::UrlPattern) => {
                    let trimmed = rule.pattern.trim();
                    if !trimmed.is_empty()
                        && Regex::new(&url_pattern_to_regex_source(trimmed)).is_ok()
                    {
                        proxy_urls.push(PacPreviewRule {
                            group_name: group.name.clone(),
                            rule_type: RuleType::UrlPattern,
                            pattern: trimmed.to_string(),
                            action: RuleAction::Proxy,
                            target_directive: directive,
                        });
                    }
                }
                (_, RuleType::ProcessName) => {
                    // Process-level rules are handled by Mihomo TUN / transparent proxy, not PAC.
                }
            }
        }
    }

    direct_suffix.sort_by(|a, b| {
        b.pattern
            .len()
            .cmp(&a.pattern.len())
            .then_with(|| a.pattern.cmp(&b.pattern))
    });
    proxy_suffix.sort_by(|a, b| {
        b.pattern
            .len()
            .cmp(&a.pattern.len())
            .then_with(|| a.pattern.cmp(&b.pattern))
    });
    direct_cidrs.sort_by(|a, b| {
        b.0.prefix_len()
            .cmp(&a.0.prefix_len())
            .then_with(|| a.0.to_string().cmp(&b.0.to_string()))
    });
    proxy_cidrs.sort_by(|a, b| {
        b.0.prefix_len()
            .cmp(&a.0.prefix_len())
            .then_with(|| a.0.to_string().cmp(&b.0.to_string()))
    });

    let mut direct_rules = Vec::new();
    direct_rules.extend(direct_exact);
    direct_rules.extend(direct_suffix);
    direct_rules.extend(direct_cidrs.into_iter().map(|(_, r)| r));
    direct_rules.extend(direct_urls);

    let mut proxy_rules = Vec::new();
    proxy_rules.extend(proxy_exact);
    proxy_rules.extend(proxy_suffix);
    proxy_rules.extend(proxy_cidrs.into_iter().map(|(_, r)| r));
    proxy_rules.extend(proxy_urls);

    let total_rules = direct_rules.len() + proxy_rules.len();
    let fallback_directive = match &input.diagnostic {
        Some(diag) if diag.mode == DiscoveryMode::Incremental => diag.observer_directive(),
        _ => "DIRECT".to_string(),
    };

    let stages = vec![
        lan_bypass_stage(1),
        PacPreviewStage {
            id: "direct_exceptions".to_string(),
            order: 2,
            title: "例外直连规则".to_string(),
            description: "优先于代理规则评估（按 精确域名 → 最长后缀 → IP/CIDR → URL 模式 顺序），命中即强制直连。"
                .to_string(),
            action_summary: "DIRECT".to_string(),
            rules: direct_rules,
        },
        PacPreviewStage {
            id: "proxy_rules".to_string(),
            order: 3,
            title: "智能代理规则".to_string(),
            description: "按 精确域名 → 最长后缀 → 字面 IP/CIDR → URL 模式 顺序匹配，命中后按分组/规则出口转发。"
                .to_string(),
            action_summary: default_directive.clone(),
            rules: proxy_rules,
        },
        PacPreviewStage {
            id: "fallback".to_string(),
            order: 4,
            title: "兜底策略".to_string(),
            description: if input.diagnostic.is_some() {
                "增量发现模式：未命中上述规则的请求将进入本地观察端口以发现遗漏域名。".to_string()
            } else {
                "白名单优先：未命中任何智能连接规则的流量一律直连放行。".to_string()
            },
            action_summary: fallback_directive.clone(),
            rules: Vec::new(),
        },
    ];

    PacStructuredPreview {
        proxy_mode: input.proxy_mode,
        diagnostic_mode,
        default_directive,
        fallback_directive,
        total_rules,
        stages,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{RuleAction, RuleItem, RuleSource, RuleType};

    fn default_target() -> ProxyTarget {
        ProxyTarget {
            id: "default".to_string(),
            protocol: ProxyProtocol::Http,
            host: "127.0.0.1".to_string(),
            port: 17890,
        }
    }

    fn us_target() -> ProxyTarget {
        ProxyTarget {
            id: "us_fixed".to_string(),
            protocol: ProxyProtocol::Http,
            host: "127.0.0.1".to_string(),
            port: 17891,
        }
    }

    fn rule(
        id: &str,
        rule_type: RuleType,
        pattern: &str,
        action: RuleAction,
        target_id: Option<&str>,
    ) -> RuleItem {
        RuleItem {
            id: id.to_string(),
            rule_type,
            pattern: pattern.to_string(),
            action,
            enabled: true,
            target_id: target_id.map(String::from),
            source: RuleSource::Manual,
            note: None,
        }
    }

    #[test]
    fn test_pac_compiler_whitelist_priority_and_no_dns_resolve() {
        let mut targets = BTreeMap::new();
        targets.insert("us_fixed".to_string(), us_target());

        let input = PacCompileInput {
            proxy_mode: ProxyMode::Whitelist,
            default_target: default_target(),
            targets,
            groups: vec![AppGroup {
                id: "grp_test".to_string(),
                name: "Test".to_string(),
                category: "custom".to_string(),
                icon: None,
                enabled: true,
                is_preset: false,
                target_id: None,
                rules: vec![
                    rule(
                        "r_direct",
                        RuleType::DomainExact,
                        "direct.github.com",
                        RuleAction::Direct,
                        None,
                    ),
                    rule(
                        "r_exact",
                        RuleType::DomainExact,
                        "exact.github.com",
                        RuleAction::Proxy,
                        Some("us_fixed"),
                    ),
                    rule(
                        "r_suffix_broad",
                        RuleType::DomainSuffix,
                        "github.com",
                        RuleAction::Proxy,
                        None,
                    ),
                    rule(
                        "r_suffix_specific",
                        RuleType::DomainSuffix,
                        "api.github.com",
                        RuleAction::Proxy,
                        Some("us_fixed"),
                    ),
                    rule(
                        "r_cidr",
                        RuleType::IpCidr,
                        "140.82.112.0/20",
                        RuleAction::Proxy,
                        None,
                    ),
                    rule(
                        "r_url",
                        RuleType::UrlPattern,
                        "*example.org/special/*",
                        RuleAction::Proxy,
                        None,
                    ),
                ],
            }],
            diagnostic: None,
        };

        let script = compile_pac(&input);

        // Engineering invariant #1: NEVER emit dnsResolve anywhere in PAC
        assert!(
            !script.contains("dnsResolve"),
            "PAC script must never call dnsResolve"
        );
        assert!(script.contains("function FindProxyForURL(url, host)"));

        // Verify priority ordering in generated script:
        // LAN bypass -> Direct exceptions -> Exact domain -> Most-specific suffix -> Literal IP/CIDR -> URL pattern -> DIRECT fallback
        let pos_lan = script
            .find("if (isLanOrLoopback(h))")
            .expect("LAN bypass check missing");
        let pos_direct = script
            .find("direct.github.com")
            .expect("direct exception missing");
        let pos_exact = script
            .find("exact.github.com")
            .expect("exact domain missing");
        let pos_suffix_specific = script
            .find("api.github.com")
            .expect("specific suffix missing");
        let pos_suffix_broad = script.find("\"github.com\"").expect("broad suffix missing");
        let pos_cidr = script
            .find("140.82.112.0/20")
            .or_else(|| script.find("2354212864"))
            .expect("CIDR rule missing");
        let pos_url = script
            .find("example\\\\.org")
            .or_else(|| script.find("example\\.org"))
            .or_else(|| script.find("example.org"))
            .expect("URL pattern missing");
        let pos_fallback = script
            .rfind("return \"DIRECT\";")
            .expect("DIRECT fallback missing");

        assert!(
            pos_lan < pos_direct,
            "LAN bypass must precede direct exceptions"
        );
        assert!(
            pos_direct < pos_exact,
            "Direct exceptions must precede exact proxy domains"
        );
        assert!(
            pos_exact < pos_suffix_specific,
            "Exact domains must precede suffix rules"
        );
        assert!(
            pos_suffix_specific < pos_suffix_broad,
            "Most-specific suffix must precede broader suffix"
        );
        assert!(
            pos_suffix_broad < pos_cidr,
            "Suffix rules must precede IP/CIDR rules"
        );
        assert!(
            pos_cidr < pos_url,
            "IP/CIDR rules must precede URL pattern rules"
        );
        assert!(
            pos_url < pos_fallback,
            "URL pattern rules must precede DIRECT fallback"
        );
    }

    #[test]
    fn test_pac_compiler_diagnostic_incremental_vs_full_direct() {
        let base_groups = vec![AppGroup {
            id: "grp_gh".to_string(),
            name: "GitHub".to_string(),
            category: "dev".to_string(),
            icon: None,
            enabled: true,
            is_preset: false,
            target_id: None,
            rules: vec![rule(
                "r_gh",
                RuleType::DomainSuffix,
                "github.com",
                RuleAction::Proxy,
                None,
            )],
        }];

        // Incremental diagnostic mode: whitelisted -> upstream proxy, unmatched -> observer_port
        let incremental_input = PacCompileInput {
            proxy_mode: ProxyMode::Whitelist,
            default_target: default_target(),
            targets: BTreeMap::new(),
            groups: base_groups.clone(),
            diagnostic: Some(DiagnosticState {
                mode: DiscoveryMode::Incremental,
                observer_port: 17999,
            }),
        };
        let inc_script = compile_pac(&incremental_input);
        assert!(!inc_script.contains("dnsResolve"));
        assert!(
            inc_script.contains("github.com"),
            "Incremental mode must preserve whitelisted rules"
        );
        assert!(
            inc_script.contains("PROXY 127.0.0.1:17890"),
            "Incremental mode must route whitelisted rules to upstream proxy"
        );
        assert!(
            inc_script.contains("PROXY 127.0.0.1:17999; DIRECT"),
            "Incremental mode must route unmatched traffic to observer port"
        );

        // FullDirect diagnostic mode: ignores whitelist, routes all non-LAN to observer_port
        let full_direct_input = PacCompileInput {
            proxy_mode: ProxyMode::Whitelist,
            default_target: default_target(),
            targets: BTreeMap::new(),
            groups: base_groups,
            diagnostic: Some(DiagnosticState {
                mode: DiscoveryMode::FullDirect,
                observer_port: 17999,
            }),
        };
        let full_script = compile_pac(&full_direct_input);
        assert!(!full_script.contains("dnsResolve"));
        assert!(
            !full_script.contains("github.com"),
            "FullDirect mode must ignore whitelist rules"
        );
        assert!(
            !full_script.contains("PROXY 127.0.0.1:17890"),
            "FullDirect mode must not route to upstream proxy"
        );
        assert!(
            full_script.contains("PROXY 127.0.0.1:17999; DIRECT"),
            "FullDirect mode must route non-LAN traffic to observer port"
        );
    }

    #[test]
    fn test_pac_compiler_ipv6_ula_does_not_misclassify_fc_fd_domains() {
        let input = PacCompileInput {
            proxy_mode: ProxyMode::Whitelist,
            default_target: default_target(),
            targets: BTreeMap::new(),
            groups: vec![AppGroup {
                id: "grp_fc".to_string(),
                name: "FC/FD Domains".to_string(),
                category: "custom".to_string(),
                icon: None,
                enabled: true,
                is_preset: false,
                target_id: None,
                rules: vec![
                    rule("r_fc2", RuleType::DomainSuffix, "fc2.com", RuleAction::Proxy, None),
                    rule("r_fdic", RuleType::DomainSuffix, "fdic.gov", RuleAction::Proxy, None),
                ],
            }],
            diagnostic: None,
        };

        let script = compile_pac(&input);
        // IPv6 ULA / link-local checks must be gated behind colon check
        assert!(script.contains("if (h.indexOf(\":\") !== -1)"));
        assert!(!script.contains("h.indexOf(\"fc\") === 0"));
        assert!(!script.contains("h.indexOf(\"fd\") === 0"));

        // Rust-side LAN/loopback check & evaluator must not misclassify fc2.com or fdic.gov
        assert!(!is_lan_or_loopback_host("fc2.com"));
        assert!(!is_lan_or_loopback_host("fdic.gov"));
        assert!(is_lan_or_loopback_host("fd00::1"));
        assert!(is_lan_or_loopback_host("fc00::1"));
        assert!(is_lan_or_loopback_host("fe80::1"));

        let res_fc2 = crate::pac::evaluator::evaluate_url(&input, "https://fc2.com/");
        assert_eq!(res_fc2.decision, "PROXY 127.0.0.1:17890");
        assert_eq!(res_fc2.matched_rule.as_deref(), Some("r_fc2"));

        let res_fdic = crate::pac::evaluator::evaluate_url(&input, "https://fdic.gov/");
        assert_eq!(res_fdic.decision, "PROXY 127.0.0.1:17890");
        assert_eq!(res_fdic.matched_rule.as_deref(), Some("r_fdic"));
    }

    #[test]
    fn test_pac_compiler_skips_invalid_url_pattern_regex() {
        let input = PacCompileInput {
            proxy_mode: ProxyMode::Whitelist,
            default_target: default_target(),
            targets: BTreeMap::new(),
            groups: vec![AppGroup {
                id: "grp_bad_regex".to_string(),
                name: "Bad Regex".to_string(),
                category: "custom".to_string(),
                icon: None,
                enabled: true,
                is_preset: false,
                target_id: None,
                rules: vec![
                    rule("r_bad_proxy", RuleType::UrlPattern, "/[unclosed/", RuleAction::Proxy, None),
                    rule("r_bad_direct", RuleType::UrlPattern, "/(unclosed/", RuleAction::Direct, None),
                ],
            }],
            diagnostic: None,
        };

        let script = compile_pac(&input);
        assert!(
            !script.contains("new RegExp"),
            "Malformed /regex/ rules must be skipped and not emitted into PAC"
        );
    }

    #[test]
    fn test_pac_compiler_deduplicates_exact_domains_first_match_wins() {
        let mut targets = BTreeMap::new();
        targets.insert("us_fixed".to_string(), us_target());

        let input = PacCompileInput {
            proxy_mode: ProxyMode::Whitelist,
            default_target: default_target(),
            targets,
            groups: vec![AppGroup {
                id: "grp_dup".to_string(),
                name: "Dup".to_string(),
                category: "custom".to_string(),
                icon: None,
                enabled: true,
                is_preset: false,
                target_id: None,
                rules: vec![
                    rule("r_first", RuleType::DomainExact, "dup.example.com", RuleAction::Proxy, Some("us_fixed")),
                    rule("r_second", RuleType::DomainExact, "DUP.EXAMPLE.COM", RuleAction::Proxy, None),
                ],
            }],
            diagnostic: None,
        };

        let script = compile_pac(&input);
        assert!(script.contains("\"dup.example.com\": \"PROXY 127.0.0.1:17891\""));
        assert!(!script.contains("\"dup.example.com\": \"PROXY 127.0.0.1:17890\""));

        let eval = crate::pac::evaluator::evaluate_url(&input, "https://dup.example.com/");
        assert_eq!(eval.decision, "PROXY 127.0.0.1:17891");
        assert_eq!(eval.matched_rule.as_deref(), Some("r_first"));
    }

    #[test]
    fn test_structured_preview_stage_ordering_and_rule_count() {
        let mut targets = BTreeMap::new();
        targets.insert("us_fixed".to_string(), us_target());

        let input = PacCompileInput {
            proxy_mode: ProxyMode::Whitelist,
            default_target: default_target(),
            targets,
            groups: vec![AppGroup {
                id: "grp_preview".to_string(),
                name: "GitHub 研发".to_string(),
                category: "开发与云平台".to_string(),
                icon: None,
                enabled: true,
                is_preset: false,
                target_id: None,
                rules: vec![
                    rule(
                        "r_dir",
                        RuleType::DomainExact,
                        "mirror.github.com",
                        RuleAction::Direct,
                        None,
                    ),
                    rule(
                        "r_exact",
                        RuleType::DomainExact,
                        "api.github.com",
                        RuleAction::Proxy,
                        Some("us_fixed"),
                    ),
                    rule(
                        "r_suf_short",
                        RuleType::DomainSuffix,
                        "github.com",
                        RuleAction::Proxy,
                        None,
                    ),
                    rule(
                        "r_suf_long",
                        RuleType::DomainSuffix,
                        "raw.githubusercontent.com",
                        RuleAction::Proxy,
                        None,
                    ),
                    rule(
                        "r_cidr",
                        RuleType::IpCidr,
                        "140.82.112.0/20",
                        RuleAction::Proxy,
                        None,
                    ),
                ],
            }],
            diagnostic: None,
        };

        let preview = build_structured_preview(&input);
        assert_eq!(preview.proxy_mode, ProxyMode::Whitelist);
        assert_eq!(preview.total_rules, 5);
        assert_eq!(preview.fallback_directive, "DIRECT");
        assert_eq!(preview.stages.len(), 4);

        let stage_ids: Vec<&str> = preview.stages.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(
            stage_ids,
            vec!["lan_bypass", "direct_exceptions", "proxy_rules", "fallback"]
        );

        // Stage 2: direct exceptions
        assert_eq!(preview.stages[1].rules.len(), 1);
        assert_eq!(preview.stages[1].rules[0].pattern, "mirror.github.com");
        assert_eq!(preview.stages[1].rules[0].group_name, "GitHub 研发");
        assert_eq!(preview.stages[1].rules[0].target_directive, "DIRECT");

        // Stage 3: proxy rules ordered exact -> longest suffix -> shorter suffix -> CIDR
        let proxy_rules = &preview.stages[2].rules;
        assert_eq!(proxy_rules.len(), 4);
        assert_eq!(proxy_rules[0].pattern, "api.github.com");
        assert_eq!(proxy_rules[0].target_directive, "PROXY 127.0.0.1:17891");
        assert_eq!(proxy_rules[1].pattern, "raw.githubusercontent.com");
        assert_eq!(proxy_rules[2].pattern, "github.com");
        assert_eq!(proxy_rules[3].pattern, "140.82.112.0/20");
    }
}
