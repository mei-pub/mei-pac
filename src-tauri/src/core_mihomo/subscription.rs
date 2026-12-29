use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const BYTES_PER_GIB: f64 = 1024.0 * 1024.0 * 1024.0;
const FETCH_TIMEOUT_SECS: u64 = 30;
const SUBSCRIPTION_USER_AGENT: &str = "clash.meta/1.18";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SubscriptionError {
    YamlParse(String),
    InvalidStructure(String),
    HttpFetch(String),
    Io(String),
}

impl fmt::Display for SubscriptionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::YamlParse(msg) => write!(f, "YAML parse error: {msg}"),
            Self::InvalidStructure(msg) => write!(f, "invalid subscription structure: {msg}"),
            Self::HttpFetch(msg) => write!(f, "HTTP fetch error: {msg}"),
            Self::Io(msg) => write!(f, "IO error: {msg}"),
        }
    }
}

impl std::error::Error for SubscriptionError {}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SubscriptionUserinfo {
    pub upload: u64,
    pub download: u64,
    pub total: u64,
    pub expire: Option<u64>,
}

impl SubscriptionUserinfo {
    pub fn remaining_bytes(&self) -> u64 {
        let used = self.upload.saturating_add(self.download);
        self.total.saturating_sub(used)
    }

    pub fn remaining_gb(&self) -> f64 {
        self.remaining_bytes() as f64 / BYTES_PER_GIB
    }

    pub fn remaining_ratio(&self) -> f64 {
        if self.total == 0 {
            0.0
        } else {
            self.remaining_bytes() as f64 / self.total as f64
        }
    }

    pub fn is_expired(&self, now_unix: u64) -> bool {
        matches!(self.expire, Some(exp) if exp > 0 && now_unix >= exp)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParsedSubscription {
    pub subscription_id: String,
    pub proxies: Vec<serde_json::Value>,
    pub proxy_providers: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubscriptionRecord {
    pub id: String,
    pub name: String,
    pub url: Option<String>,
    pub enabled: bool,
    #[serde(default)]
    pub proxies: Vec<serde_json::Value>,
    #[serde(default)]
    pub proxy_providers: BTreeMap<String, serde_json::Value>,
    #[serde(default)]
    pub userinfo: Option<SubscriptionUserinfo>,
    #[serde(default)]
    pub manual_quota_gb: Option<f64>,
    #[serde(default)]
    pub last_updated: Option<u64>,
    #[serde(default)]
    pub update_interval_mins: Option<u64>,
}

impl SubscriptionRecord {
    pub fn effective_remaining_gb(&self) -> Option<f64> {
        if let Some(info) = &self.userinfo {
            if info.total > 0 {
                return Some(info.remaining_gb());
            }
        }
        self.manual_quota_gb
    }

    pub fn from_local_yaml(
        id: &str,
        name: &str,
        yaml_text: &str,
        manual_quota_gb: Option<f64>,
    ) -> Result<Self, SubscriptionError> {
        let parsed = parse_clash_yaml(id, yaml_text)?;
        Ok(Self {
            id: id.to_string(),
            name: name.to_string(),
            url: None,
            enabled: true,
            proxies: parsed.proxies,
            proxy_providers: parsed.proxy_providers,
            userinfo: None,
            manual_quota_gb,
            last_updated: current_unix_timestamp(),
            update_interval_mins: None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UnifiedNode {
    pub namespaced_name: String,
    pub subscription_id: String,
    pub subscription_name: String,
    pub original_name: String,
    pub node_type: String,
    pub server: Option<String>,
    pub port: Option<u16>,
    pub udp: Option<bool>,
    pub raw_proxy: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubscriptionSummary {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub node_count: usize,
    pub provider_count: usize,
    pub userinfo: Option<SubscriptionUserinfo>,
    pub manual_quota_gb: Option<f64>,
    pub effective_remaining_gb: Option<f64>,
    pub last_updated: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UnifiedNodePool {
    pub nodes: Vec<UnifiedNode>,
    pub proxy_providers: BTreeMap<String, serde_json::Value>,
    pub subscriptions: Vec<SubscriptionSummary>,
}

pub fn namespace_name(sub_id: &str, original_name: &str) -> String {
    format!("sub_{sub_id}::{original_name}")
}

fn parse_u64_lenient(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    if let Ok(v) = trimmed.parse::<u64>() {
        return Some(v);
    }
    if let Ok(f) = trimmed.parse::<f64>() {
        if f.is_finite() && f >= 0.0 && f <= u64::MAX as f64 {
            return Some(f.floor() as u64);
        }
    }
    None
}

pub fn parse_subscription_userinfo(header: &str) -> Option<SubscriptionUserinfo> {
    let mut upload: u64 = 0;
    let mut download: u64 = 0;
    let mut total: u64 = 0;
    let mut expire: Option<u64> = None;
    let mut matched_any = false;

    for part in header.split(';') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        let Some((key, val)) = part.split_once('=') else {
            continue;
        };
        let Some(parsed_val) = parse_u64_lenient(val) else {
            continue;
        };

        match key.trim().to_ascii_lowercase().as_str() {
            "upload" => {
                upload = parsed_val;
                matched_any = true;
            }
            "download" => {
                download = parsed_val;
                matched_any = true;
            }
            "total" => {
                total = parsed_val;
                matched_any = true;
            }
            "expire" => {
                expire = Some(parsed_val);
                matched_any = true;
            }
            _ => {}
        }
    }

    if matched_any {
        Some(SubscriptionUserinfo {
            upload,
            download,
            total,
            expire,
        })
    } else {
        None
    }
}

pub fn parse_clash_yaml(
    sub_id: &str,
    yaml_text: &str,
) -> Result<ParsedSubscription, SubscriptionError> {
    let doc: serde_yaml::Value =
        serde_yaml::from_str(yaml_text).map_err(|e| SubscriptionError::YamlParse(e.to_string()))?;

    let root = doc.as_mapping().ok_or_else(|| {
        SubscriptionError::InvalidStructure("Clash YAML root must be a mapping".to_string())
    })?;

    // Extract only `proxies` and `proxy-providers`; intentionally ignore `rules`,
    // `rule-providers`, `proxy-groups`, and any other top-level Clash sections.
    let mut proxies = Vec::new();
    if let Some(raw_proxies) = root.get(serde_yaml::Value::String("proxies".to_string())) {
        if !raw_proxies.is_null() {
            let seq = raw_proxies.as_sequence().ok_or_else(|| {
                SubscriptionError::InvalidStructure("`proxies` must be a sequence".to_string())
            })?;
            for item in seq {
                let json_val = serde_json::to_value(item).map_err(|e| {
                    SubscriptionError::InvalidStructure(format!(
                        "failed to convert proxy entry to JSON: {e}"
                    ))
                })?;
                if let Some(obj) = json_val.as_object() {
                    let has_valid_name = obj
                        .get("name")
                        .and_then(|v| v.as_str())
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                    if has_valid_name {
                        proxies.push(json_val);
                    }
                }
            }
        }
    }

    let mut proxy_providers = BTreeMap::new();
    if let Some(raw_providers) =
        root.get(serde_yaml::Value::String("proxy-providers".to_string()))
    {
        if !raw_providers.is_null() {
            let mapping = raw_providers.as_mapping().ok_or_else(|| {
                SubscriptionError::InvalidStructure(
                    "`proxy-providers` must be a mapping".to_string(),
                )
            })?;
            for (k, v) in mapping {
                let Some(provider_name) = k.as_str() else {
                    continue;
                };
                if provider_name.trim().is_empty() {
                    continue;
                }
                let json_val = serde_json::to_value(v).map_err(|e| {
                    SubscriptionError::InvalidStructure(format!(
                        "failed to convert proxy-provider `{provider_name}` to JSON: {e}"
                    ))
                })?;
                if json_val.is_object() {
                    proxy_providers.insert(provider_name.to_string(), json_val);
                }
            }
        }
    }

    Ok(ParsedSubscription {
        subscription_id: sub_id.to_string(),
        proxies,
        proxy_providers,
    })
}

pub fn build_unified_node_pool(subs: &[SubscriptionRecord]) -> UnifiedNodePool {
    let mut nodes = Vec::new();
    let mut proxy_providers = BTreeMap::new();
    let mut subscriptions = Vec::with_capacity(subs.len());
    let mut seen_names: HashSet<String> = HashSet::new();

    for sub in subs {
        let mut included_nodes = 0usize;
        let mut included_providers = 0usize;

        if sub.enabled {
            for proxy in &sub.proxies {
                let Some(original_name) = proxy
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };

                let node_type = proxy
                    .get("type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown")
                    .to_string();

                let base_name = namespace_name(&sub.id, original_name);
                let namespaced_name = if seen_names.insert(base_name.clone()) {
                    base_name
                } else {
                    let mut suffix = 2usize;
                    loop {
                        let candidate = format!("{base_name} #{suffix}");
                        if seen_names.insert(candidate.clone()) {
                            break candidate;
                        }
                        suffix += 1;
                    }
                };

                let mut raw_proxy = proxy.clone();
                if let Some(obj) = raw_proxy.as_object_mut() {
                    obj.insert(
                        "name".to_string(),
                        serde_json::Value::String(namespaced_name.clone()),
                    );
                }

                let server = raw_proxy
                    .get("server")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let port = raw_proxy.get("port").and_then(|v| {
                    v.as_u64()
                        .and_then(|p| u16::try_from(p).ok())
                        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u16>().ok()))
                });
                let udp = raw_proxy.get("udp").and_then(|v| v.as_bool());

                nodes.push(UnifiedNode {
                    namespaced_name,
                    subscription_id: sub.id.clone(),
                    subscription_name: sub.name.clone(),
                    original_name: original_name.to_string(),
                    node_type,
                    server,
                    port,
                    udp,
                    raw_proxy,
                });
                included_nodes += 1;
            }

            for (provider_name, provider_val) in &sub.proxy_providers {
                let namespaced_provider = namespace_name(&sub.id, provider_name);
                proxy_providers.insert(namespaced_provider, provider_val.clone());
                included_providers += 1;
            }
        }

        subscriptions.push(SubscriptionSummary {
            id: sub.id.clone(),
            name: sub.name.clone(),
            enabled: sub.enabled,
            node_count: if sub.enabled {
                included_nodes
            } else {
                sub.proxies.len()
            },
            provider_count: if sub.enabled {
                included_providers
            } else {
                sub.proxy_providers.len()
            },
            userinfo: sub.userinfo.clone(),
            manual_quota_gb: sub.manual_quota_gb,
            effective_remaining_gb: sub.effective_remaining_gb(),
            last_updated: sub.last_updated,
        });
    }

    UnifiedNodePool {
        nodes,
        proxy_providers,
        subscriptions,
    }
}

pub async fn fetch_subscription_url(
    id: &str,
    name: &str,
    url: &str,
) -> Result<SubscriptionRecord, SubscriptionError> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(FETCH_TIMEOUT_SECS))
        .user_agent(SUBSCRIPTION_USER_AGENT)
        .build()
        .map_err(|e| SubscriptionError::HttpFetch(format!("failed to build HTTP client: {e}")))?;

    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| SubscriptionError::HttpFetch(format!("request failed: {e}")))?
        .error_for_status()
        .map_err(|e| SubscriptionError::HttpFetch(format!("HTTP error status: {e}")))?;

    let userinfo = response
        .headers()
        .get("subscription-userinfo")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_subscription_userinfo);

    let body = response
        .text()
        .await
        .map_err(|e| SubscriptionError::HttpFetch(format!("failed to read response body: {e}")))?;

    let parsed = parse_clash_yaml(id, &body)?;

    Ok(SubscriptionRecord {
        id: id.to_string(),
        name: name.to_string(),
        url: Some(url.to_string()),
        enabled: true,
        proxies: parsed.proxies,
        proxy_providers: parsed.proxy_providers,
        userinfo,
        manual_quota_gb: None,
        last_updated: current_unix_timestamp(),
        update_interval_mins: None,
    })
}

fn current_unix_timestamp() -> Option<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_multi_subscription_namespaces_duplicate_node_names() {
        let sub_a = SubscriptionRecord {
            id: "a".to_string(),
            name: "Provider A".to_string(),
            url: Some("https://a.example/sub.yaml".to_string()),
            enabled: true,
            proxies: vec![json!({
                "name": "HK 01",
                "type": "ss",
                "server": "1.1.1.1",
                "port": 443
            })],
            proxy_providers: BTreeMap::from([(
                "edge".to_string(),
                json!({ "type": "http", "url": "https://a.example/p.yaml" }),
            )]),
            userinfo: None,
            manual_quota_gb: Some(100.0),
            last_updated: Some(1_700_000_000),
            update_interval_mins: None,
        };

        let sub_b = SubscriptionRecord {
            id: "b".to_string(),
            name: "Provider B".to_string(),
            url: Some("https://b.example/sub.yaml".to_string()),
            enabled: true,
            proxies: vec![json!({
                "name": "HK 01",
                "type": "vmess",
                "server": "2.2.2.2",
                "port": 8443
            })],
            proxy_providers: BTreeMap::from([(
                "edge".to_string(),
                json!({ "type": "http", "url": "https://b.example/p.yaml" }),
            )]),
            userinfo: None,
            manual_quota_gb: Some(50.0),
            last_updated: Some(1_700_000_001),
            update_interval_mins: None,
        };

        let disabled_sub = SubscriptionRecord {
            id: "c".to_string(),
            name: "Disabled".to_string(),
            url: None,
            enabled: false,
            proxies: vec![json!({
                "name": "HK 01",
                "type": "trojan",
                "server": "3.3.3.3",
                "port": 443
            })],
            proxy_providers: BTreeMap::from([(
                "edge".to_string(),
                json!({ "type": "http", "url": "https://c.example/p.yaml" }),
            )]),
            userinfo: None,
            manual_quota_gb: None,
            last_updated: None,
            update_interval_mins: None,
        };

        let pool = build_unified_node_pool(&[sub_a, sub_b, disabled_sub]);

        assert_eq!(pool.nodes.len(), 2);
        assert_eq!(pool.nodes[0].namespaced_name, "sub_a::HK 01");
        assert_eq!(pool.nodes[0].original_name, "HK 01");
        assert_eq!(pool.nodes[0].node_type, "ss");
        assert_eq!(pool.nodes[0].raw_proxy["name"], json!("sub_a::HK 01"));

        assert_eq!(pool.nodes[1].namespaced_name, "sub_b::HK 01");
        assert_eq!(pool.nodes[1].original_name, "HK 01");
        assert_eq!(pool.nodes[1].node_type, "vmess");
        assert_eq!(pool.nodes[1].raw_proxy["name"], json!("sub_b::HK 01"));

        assert_eq!(pool.proxy_providers.len(), 2);
        assert!(pool.proxy_providers.contains_key("sub_a::edge"));
        assert!(pool.proxy_providers.contains_key("sub_b::edge"));
        assert!(!pool.proxy_providers.contains_key("sub_c::edge"));
        assert_eq!(pool.subscriptions.len(), 3);
    }

    #[test]
    fn test_parse_subscription_userinfo_header() {
        let info = parse_subscription_userinfo(
            "upload=100; download=400; total=1000; expire=1800000000",
        )
        .expect("should parse valid userinfo header");

        assert_eq!(info.upload, 100);
        assert_eq!(info.download, 400);
        assert_eq!(info.total, 1000);
        assert_eq!(info.expire, Some(1_800_000_000));
        assert_eq!(info.remaining_bytes(), 500);
        assert!((info.remaining_ratio() - 0.5).abs() < 1e-9);
        assert!(!info.is_expired(1_799_999_999));
        assert!(info.is_expired(1_800_000_000));

        // Case-insensitive, extra spaces, missing expire
        let partial = parse_subscription_userinfo("  UPLOAD = 1073741824 ; Total = 3221225472 ; ")
            .expect("should parse partial case-insensitive header");
        assert_eq!(partial.upload, 1_073_741_824);
        assert_eq!(partial.download, 0);
        assert_eq!(partial.total, 3_221_225_472);
        assert_eq!(partial.expire, None);
        assert!((partial.remaining_gb() - 2.0).abs() < 1e-9);
        assert!(!partial.is_expired(2_000_000_000));

        // Garbage or empty header returns None
        assert_eq!(parse_subscription_userinfo(""), None);
        assert_eq!(parse_subscription_userinfo("foo=bar; baz=qux"), None);
    }

    #[test]
    fn test_parse_clash_yaml_extracts_proxies_and_providers_while_ignoring_rules() {
        let yaml = r#"
port: 7890
mode: rule
proxies:
  - name: "HK 01"
    type: ss
    server: hk1.example.com
    port: 443
    cipher: aes-256-gcm
    password: secret
  - name: "JP 01"
    type: trojan
    server: jp1.example.com
    port: 443
    password: secret
proxy-providers:
  provider_hk:
    type: http
    url: https://example.com/hk.yaml
    interval: 3600
proxy-groups:
  - name: PROXY
    type: select
    proxies:
      - "HK 01"
rule-providers:
  reject:
    type: http
    behavior: domain
    url: https://example.com/reject.yaml
rules:
  - DOMAIN-SUFFIX,google.com,PROXY
  - MATCH,DIRECT
"#;

        let parsed = parse_clash_yaml("alpha", yaml).expect("should parse valid Clash YAML");

        assert_eq!(parsed.subscription_id, "alpha");
        assert_eq!(parsed.proxies.len(), 2);
        assert_eq!(parsed.proxies[0]["name"], json!("HK 01"));
        assert_eq!(parsed.proxies[1]["name"], json!("JP 01"));
        assert_eq!(parsed.proxy_providers.len(), 1);
        assert!(parsed.proxy_providers.contains_key("provider_hk"));

        // Ensure serialized parsed output contains no rules, rule-providers, or proxy-groups
        let serialized = serde_json::to_string(&parsed).expect("serialize parsed");
        assert!(!serialized.contains("DOMAIN-SUFFIX"));
        assert!(!serialized.contains("rule-providers"));
        assert!(!serialized.contains("proxy-groups"));
    }

    #[test]
    fn test_effective_remaining_gb_and_local_yaml_import() {
        let yaml = r#"
proxies:
  - name: "US 01"
    type: vless
    server: us.example.com
    port: 443
"#;
        let mut rec = SubscriptionRecord::from_local_yaml("local1", "Local", yaml, Some(25.5))
            .expect("should import local yaml");
        assert_eq!(rec.effective_remaining_gb(), Some(25.5));
        assert!(rec.last_updated.is_some());

        // Userinfo with positive total overrides manual quota
        rec.userinfo = Some(SubscriptionUserinfo {
            upload: 0,
            download: 1_073_741_824,
            total: 5_368_709_120,
            expire: Some(0),
        });
        assert!((rec.effective_remaining_gb().unwrap() - 4.0).abs() < 1e-9);
        assert!(!rec.userinfo.as_ref().unwrap().is_expired(2_000_000_000));
    }

    #[test]
    fn test_intra_subscription_duplicate_names_are_disambiguated() {
        let sub = SubscriptionRecord {
            id: "dup".to_string(),
            name: "Dup".to_string(),
            url: None,
            enabled: true,
            proxies: vec![
                json!({ "name": "SG 01", "type": "ss", "server": "1.1.1.1", "port": 443 }),
                json!({ "name": "SG 01", "type": "ss", "server": "2.2.2.2", "port": 443 }),
            ],
            proxy_providers: BTreeMap::new(),
            userinfo: None,
            manual_quota_gb: None,
            last_updated: None,
            update_interval_mins: None,
        };

        let pool = build_unified_node_pool(&[sub]);
        assert_eq!(pool.nodes.len(), 2);
        assert_eq!(pool.nodes[0].namespaced_name, "sub_dup::SG 01");
        assert_eq!(pool.nodes[1].namespaced_name, "sub_dup::SG 01 #2");
        assert_eq!(pool.nodes[1].raw_proxy["name"], json!("sub_dup::SG 01 #2"));
    }

    #[tokio::test]
    async fn test_fetch_subscription_url_reads_userinfo_and_parses_yaml() {
        use axum::http::{HeaderMap, HeaderValue};
        use axum::routing::get;
        use axum::Router;

        let app = Router::new().route(
            "/sub.yaml",
            get(|| async {
                let mut headers = HeaderMap::new();
                headers.insert(
                    "Subscription-Userinfo",
                    HeaderValue::from_static(
                        "upload=100; download=400; total=1000; expire=1900000000",
                    ),
                );
                let body = r#"
proxies:
  - name: "TW 01"
    type: trojan
    server: tw.example.com
    port: 443
rules:
  - MATCH,PROXY
"#;
                (headers, body)
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind test server");
        let addr = listener.local_addr().expect("local addr");

        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let url = format!("http://{addr}/sub.yaml");
        let record = fetch_subscription_url("remote1", "Remote Sub", &url)
            .await
            .expect("should fetch subscription");

        handle.abort();

        assert_eq!(record.id, "remote1");
        assert_eq!(record.name, "Remote Sub");
        assert_eq!(record.url.as_deref(), Some(url.as_str()));
        assert!(record.enabled);
        assert_eq!(record.proxies.len(), 1);
        assert_eq!(record.proxies[0]["name"], json!("TW 01"));
        let info = record.userinfo.expect("should parse userinfo header");
        assert_eq!(info.remaining_bytes(), 500);
        assert_eq!(info.expire, Some(1_900_000_000));
    }
}
