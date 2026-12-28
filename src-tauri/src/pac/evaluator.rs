use crate::model::{DiscoveryMode, ProxyMode};
use crate::pac::compiler::{
    collect_compiled_rules, is_lan_or_loopback_host, PacCompileInput,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use url::Url;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PacEvalResult {
    pub decision: String,
    pub matched_rule: Option<String>,
    pub normalized_url: String,
    pub https_path_stripped: bool,
}

fn match_suffix(host: &str, suffix: &str) -> bool {
    host == suffix
        || (host.len() > suffix.len()
            && host.ends_with(suffix)
            && host.as_bytes()[host.len() - suffix.len() - 1] == b'.')
}

fn normalize_url_for_pac(raw_url: &str) -> (String, String, bool) {
    let trimmed = raw_url.trim();
    let parsed = Url::parse(trimmed).or_else(|_| Url::parse(&format!("http://{}", trimmed)));

    let Ok(url) = parsed else {
        return (trimmed.to_string(), String::new(), false);
    };

    let host = url
        .host_str()
        .unwrap_or_default()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();

    if url.scheme().eq_ignore_ascii_case("https") {
        let has_non_root_path = url.path() != "/" && !url.path().is_empty();
        let has_query = url.query().is_some();
        let has_fragment = url.fragment().is_some();
        let stripped = has_non_root_path || has_query || has_fragment;

        let host_part = url.host_str().unwrap_or_default();
        let normalized = match url.port() {
            Some(port) => format!("https://{}:{}/", host_part, port),
            None => format!("https://{}/", host_part),
        };
        (normalized, host, stripped)
    } else {
        (url.to_string(), host, false)
    }
}

pub fn evaluate_url(input: &PacCompileInput, raw_url: &str) -> PacEvalResult {
    let (normalized_url, host, https_path_stripped) = normalize_url_for_pac(raw_url);

    // Diagnostic FullDirect mode
    if let Some(diag) = &input.diagnostic {
        if diag.mode == DiscoveryMode::FullDirect {
            if is_lan_or_loopback_host(&host) {
                return PacEvalResult {
                    decision: "DIRECT".to_string(),
                    matched_rule: Some("lan_bypass".to_string()),
                    normalized_url,
                    https_path_stripped,
                };
            }
            return PacEvalResult {
                decision: diag.observer_directive(),
                matched_rule: Some("diagnostic_full_direct".to_string()),
                normalized_url,
                https_path_stripped,
            };
        }
    }

    // Normal Direct mode
    if input.diagnostic.is_none() && input.proxy_mode == ProxyMode::Direct {
        return PacEvalResult {
            decision: "DIRECT".to_string(),
            matched_rule: Some("direct_mode".to_string()),
            normalized_url,
            https_path_stripped,
        };
    }

    // Normal Global mode
    if input.diagnostic.is_none() && input.proxy_mode == ProxyMode::Global {
        if is_lan_or_loopback_host(&host) {
            return PacEvalResult {
                decision: "DIRECT".to_string(),
                matched_rule: Some("lan_bypass".to_string()),
                normalized_url,
                https_path_stripped,
            };
        }
        return PacEvalResult {
            decision: input.default_target.to_pac_directive(),
            matched_rule: Some("global_mode".to_string()),
            normalized_url,
            https_path_stripped,
        };
    }

    // Whitelist mode OR Diagnostic Incremental mode
    // 1. LAN / loopback bypass
    if is_lan_or_loopback_host(&host) {
        return PacEvalResult {
            decision: "DIRECT".to_string(),
            matched_rule: Some("lan_bypass".to_string()),
            normalized_url,
            https_path_stripped,
        };
    }

    let rules = collect_compiled_rules(input);
    let host_ip = host.parse::<IpAddr>().ok();

    // 2. Direct exceptions
    for (domain, rule_id) in &rules.direct_exact {
        if host == *domain {
            return PacEvalResult {
                decision: "DIRECT".to_string(),
                matched_rule: Some(rule_id.clone()),
                normalized_url,
                https_path_stripped,
            };
        }
    }
    for (suffix, rule_id) in &rules.direct_suffix {
        if match_suffix(&host, suffix) {
            return PacEvalResult {
                decision: "DIRECT".to_string(),
                matched_rule: Some(rule_id.clone()),
                normalized_url,
                https_path_stripped,
            };
        }
    }
    if let Some(ip) = host_ip {
        for (net, rule_id) in &rules.direct_cidrs {
            if net.contains(&ip) {
                return PacEvalResult {
                    decision: "DIRECT".to_string(),
                    matched_rule: Some(rule_id.clone()),
                    normalized_url,
                    https_path_stripped,
                };
            }
        }
    }
    for (regex_src, rule_id) in &rules.direct_url_patterns {
        if let Ok(re) = Regex::new(regex_src) {
            if re.is_match(&normalized_url) {
                return PacEvalResult {
                    decision: "DIRECT".to_string(),
                    matched_rule: Some(rule_id.clone()),
                    normalized_url,
                    https_path_stripped,
                };
            }
        }
    }

    // 3. Exact proxy domains
    for (domain, directive, rule_id) in &rules.proxy_exact {
        if host == *domain {
            return PacEvalResult {
                decision: directive.clone(),
                matched_rule: Some(rule_id.clone()),
                normalized_url,
                https_path_stripped,
            };
        }
    }

    // 4. Most-specific proxy suffixes
    for (suffix, directive, rule_id) in &rules.proxy_suffix {
        if match_suffix(&host, suffix) {
            return PacEvalResult {
                decision: directive.clone(),
                matched_rule: Some(rule_id.clone()),
                normalized_url,
                https_path_stripped,
            };
        }
    }

    // 5. Literal IP / CIDR proxy rules
    if let Some(ip) = host_ip {
        for (net, directive, rule_id) in &rules.proxy_cidrs {
            if net.contains(&ip) {
                return PacEvalResult {
                    decision: directive.clone(),
                    matched_rule: Some(rule_id.clone()),
                    normalized_url,
                    https_path_stripped,
                };
            }
        }
    }

    // 6. Proxy URL patterns (evaluated against normalized_url!)
    for (regex_src, directive, rule_id) in &rules.proxy_url_patterns {
        if let Ok(re) = Regex::new(regex_src) {
            if re.is_match(&normalized_url) {
                return PacEvalResult {
                    decision: directive.clone(),
                    matched_rule: Some(rule_id.clone()),
                    normalized_url,
                    https_path_stripped,
                };
            }
        }
    }

    // 7. Fallback
    if let Some(diag) = &input.diagnostic {
        if diag.mode == DiscoveryMode::Incremental {
            return PacEvalResult {
                decision: diag.observer_directive(),
                matched_rule: Some("diagnostic_observer_fallback".to_string()),
                normalized_url,
                https_path_stripped,
            };
        }
    }

    PacEvalResult {
        decision: "DIRECT".to_string(),
        matched_rule: Some("default_direct".to_string()),
        normalized_url,
        https_path_stripped,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        AppGroup, ProxyMode, ProxyProtocol, RuleAction, RuleItem, RuleSource, RuleType,
    };
    use crate::pac::compiler::ProxyTarget;
    use std::collections::BTreeMap;

    #[test]
    fn test_pac_evaluator_strips_https_path_like_browsers() {
        let input = PacCompileInput {
            proxy_mode: ProxyMode::Whitelist,
            default_target: ProxyTarget {
                id: "default".to_string(),
                protocol: ProxyProtocol::Http,
                host: "127.0.0.1".to_string(),
                port: 17890,
            },
            targets: BTreeMap::new(),
            groups: vec![AppGroup {
                id: "grp_url".to_string(),
                name: "URL Test".to_string(),
                category: "custom".to_string(),
                icon: None,
                enabled: true,
                is_preset: false,
                target_id: None,
                rules: vec![RuleItem {
                    id: "r_secret_path".to_string(),
                    rule_type: RuleType::UrlPattern,
                    pattern: "*example.com/secret/*".to_string(),
                    action: RuleAction::Proxy,
                    enabled: true,
                    target_id: None,
                    source: RuleSource::Manual,
                    note: None,
                }],
            }],
            diagnostic: None,
        };

        // HTTPS URL: browser strips path & query before PAC sees it -> must NOT match `/secret/*`
        let https_res = evaluate_url(&input, "https://example.com/secret/path?k=v");
        assert_eq!(https_res.normalized_url, "https://example.com/");
        assert!(https_res.https_path_stripped);
        assert_eq!(https_res.decision, "DIRECT");
        assert_ne!(https_res.matched_rule.as_deref(), Some("r_secret_path"));

        // HTTP URL: path is NOT stripped -> DOES match `/secret/*`
        let http_res = evaluate_url(&input, "http://example.com/secret/path?k=v");
        assert_eq!(http_res.normalized_url, "http://example.com/secret/path?k=v");
        assert!(!http_res.https_path_stripped);
        assert_eq!(http_res.decision, "PROXY 127.0.0.1:17890");
        assert_eq!(http_res.matched_rule.as_deref(), Some("r_secret_path"));
    }

    #[test]
    fn test_pac_evaluator_whitelist_priority_order() {
        let mut targets = BTreeMap::new();
        targets.insert(
            "us_fixed".to_string(),
            ProxyTarget {
                id: "us_fixed".to_string(),
                protocol: ProxyProtocol::Http,
                host: "127.0.0.1".to_string(),
                port: 17891,
            },
        );

        let input = PacCompileInput {
            proxy_mode: ProxyMode::Whitelist,
            default_target: ProxyTarget {
                id: "default".to_string(),
                protocol: ProxyProtocol::Http,
                host: "127.0.0.1".to_string(),
                port: 17890,
            },
            targets,
            groups: vec![AppGroup {
                id: "grp_1".to_string(),
                name: "Test".to_string(),
                category: "custom".to_string(),
                icon: None,
                enabled: true,
                is_preset: false,
                target_id: None,
                rules: vec![
                    RuleItem {
                        id: "r_direct".to_string(),
                        rule_type: RuleType::DomainExact,
                        pattern: "direct.github.com".to_string(),
                        action: RuleAction::Direct,
                        enabled: true,
                        target_id: None,
                        source: RuleSource::Manual,
                        note: None,
                    },
                    RuleItem {
                        id: "r_suffix_broad".to_string(),
                        rule_type: RuleType::DomainSuffix,
                        pattern: "github.com".to_string(),
                        action: RuleAction::Proxy,
                        enabled: true,
                        target_id: None,
                        source: RuleSource::Manual,
                        note: None,
                    },
                    RuleItem {
                        id: "r_suffix_specific".to_string(),
                        rule_type: RuleType::DomainSuffix,
                        pattern: "api.github.com".to_string(),
                        action: RuleAction::Proxy,
                        enabled: true,
                        target_id: Some("us_fixed".to_string()),
                        source: RuleSource::Manual,
                        note: None,
                    },
                    RuleItem {
                        id: "r_cidr".to_string(),
                        rule_type: RuleType::IpCidr,
                        pattern: "140.82.112.0/20".to_string(),
                        action: RuleAction::Proxy,
                        enabled: true,
                        target_id: None,
                        source: RuleSource::Manual,
                        note: None,
                    },
                ],
            }],
            diagnostic: None,
        };

        // LAN bypass
        let lan = evaluate_url(&input, "http://192.168.1.1/admin");
        assert_eq!(lan.decision, "DIRECT");
        assert_eq!(lan.matched_rule.as_deref(), Some("lan_bypass"));

        // Direct exception beats suffix proxy
        let direct_exc = evaluate_url(&input, "https://direct.github.com/login");
        assert_eq!(direct_exc.decision, "DIRECT");
        assert_eq!(direct_exc.matched_rule.as_deref(), Some("r_direct"));

        // Most-specific suffix beats broad suffix
        let specific = evaluate_url(&input, "https://v2.api.github.com/repos");
        assert_eq!(specific.decision, "PROXY 127.0.0.1:17891");
        assert_eq!(specific.matched_rule.as_deref(), Some("r_suffix_specific"));

        // Broad suffix matches other subdomains
        let broad = evaluate_url(&input, "https://gist.github.com/");
        assert_eq!(broad.decision, "PROXY 127.0.0.1:17890");
        assert_eq!(broad.matched_rule.as_deref(), Some("r_suffix_broad"));

        // Literal IP/CIDR matches
        let cidr = evaluate_url(&input, "https://140.82.113.4/");
        assert_eq!(cidr.decision, "PROXY 127.0.0.1:17890");
        assert_eq!(cidr.matched_rule.as_deref(), Some("r_cidr"));

        // Unmatched domain falls back to DIRECT
        let fallback = evaluate_url(&input, "https://baidu.com/");
        assert_eq!(fallback.decision, "DIRECT");
        assert_eq!(fallback.matched_rule.as_deref(), Some("default_direct"));
    }
}
