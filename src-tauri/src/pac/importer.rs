use crate::model::{RuleAction, RuleType};
use crate::pac::compiler::{normalize_domain, parse_ip_cidr};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::net::IpAddr;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PacImportStrategy {
    #[default]
    DedupIncremental,
    OverwriteGroup,
    ClearAllOverwrite,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedPacRule {
    pub rule_type: RuleType,
    pub pattern: String,
    pub action: RuleAction,
}

fn action_from_return_value(ret: &str) -> RuleAction {
    let trimmed = ret.trim();
    if trimmed.eq_ignore_ascii_case("DIRECT") {
        RuleAction::Direct
    } else {
        RuleAction::Proxy
    }
}

fn is_loopback_or_local_pattern(pattern: &str) -> bool {
    let lower = pattern
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();

    if lower.is_empty()
        || lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower == "::1"
        || lower == "0.0.0.0"
    {
        return true;
    }

    if let Ok(ip) = lower.parse::<IpAddr>() {
        return ip.is_loopback() || ip.is_unspecified();
    }

    if let Some(net) = parse_ip_cidr(&lower) {
        let addr = net.addr();
        return addr.is_loopback() || addr.is_unspecified();
    }

    false
}

fn unescape_regex_host(raw: &str) -> Option<String> {
    let unescaped = raw.replace(r"\.", ".");
    let trimmed = unescaped.trim().trim_start_matches('.').trim_end_matches('.');
    if trimmed.is_empty() {
        return None;
    }
    // Reject patterns that still contain regex metacharacters
    if trimmed.chars().any(|c| {
        matches!(
            c,
            '\\' | '[' | ']' | '(' | ')' | '{' | '}' | '*' | '+' | '?' | '|' | '^' | '$' | ' '
        )
    }) {
        return None;
    }
    Some(trimmed.to_ascii_lowercase())
}

fn classify_exact_host_or_ip(raw_host: &str) -> Option<(RuleType, String)> {
    let trimmed = raw_host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();

    if trimmed.is_empty() || is_loopback_or_local_pattern(&trimmed) {
        return None;
    }

    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        let cidr = match ip {
            IpAddr::V4(v4) => format!("{v4}/32"),
            IpAddr::V6(v6) => format!("{v6}/128"),
        };
        return Some((RuleType::IpCidr, cidr));
    }

    let domain = normalize_domain(&trimmed);
    if domain.is_empty() || !domain.contains('.') || is_loopback_or_local_pattern(&domain) {
        return None;
    }

    Some((RuleType::DomainExact, domain))
}

fn push_unique(
    out: &mut Vec<ParsedPacRule>,
    seen: &mut HashSet<(RuleType, String)>,
    rule_type: RuleType,
    pattern: String,
    action: RuleAction,
) {
    let norm = match rule_type {
        RuleType::DomainExact | RuleType::DomainSuffix => normalize_domain(&pattern),
        RuleType::IpCidr => match parse_ip_cidr(&pattern) {
            Some(net) => net.to_string(),
            None => return,
        },
        RuleType::UrlPattern | RuleType::ProcessName => pattern.trim().to_string(),
    };

    if norm.is_empty() || is_loopback_or_local_pattern(&norm) {
        return;
    }

    if seen.insert((rule_type, norm.clone())) {
        out.push(ParsedPacRule {
            rule_type,
            pattern: norm,
            action,
        });
    }
}

/// Parses SwitchyOmega PAC, standard PAC, and Mei PAC exported scripts into deduplicated rules.
pub fn parse_pac_rules(pac_content: &str) -> Vec<ParsedPacRule> {
    let mut rules = Vec::new();
    let mut seen: HashSet<(RuleType, String)> = HashSet::new();

    // 1. Mei PAC structured declarations:
    //    var DIRECT_EXACT = {"a.com": 1, ...};
    //    var DIRECT_SUFFIXES = ["a.com", ...]; (or DIRECT_SUFFIX)
    //    var EXACT_PROXY = {"a.com": "PROXY ...", ...};
    //    var SUFFIX_PROXY = [["a.com", "PROXY ..."], ...];
    //    var CIDR_PROXY = [["1.2.3.4/32", "PROXY ..."], ...];
    let re_direct_exact_block =
        Regex::new(r"(?s)\bvar\s+DIRECT_EXACT\s*=\s*\{(.*?)\}\s*;").unwrap();
    let re_direct_suffix_block =
        Regex::new(r"(?s)\bvar\s+DIRECT_SUFFIX(?:ES)?\s*=\s*\[(.*?)\]\s*;").unwrap();
    let re_exact_proxy_block =
        Regex::new(r"(?s)\bvar\s+EXACT_PROXY\s*=\s*\{(.*?)\}\s*;").unwrap();
    let re_suffix_proxy_block =
        Regex::new(r"(?s)\bvar\s+SUFFIX_PROXY\s*=\s*\[(.*?)\]\s*;").unwrap();
    let re_cidr_proxy_block =
        Regex::new(r"(?s)\bvar\s+CIDR_PROXY\s*=\s*\[(.*?)\]\s*;").unwrap();

    let re_obj_key_only = Regex::new(r#"["']([^"']+)["']\s*:"#).unwrap();
    let re_obj_kv = Regex::new(r#"["']([^"']+)["']\s*:\s*["']([^"']+)["']"#).unwrap();
    let re_str_item = Regex::new(r#"["']([^"']+)["']"#).unwrap();
    let re_pair_item =
        Regex::new(r#"\[\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']\s*\]"#).unwrap();

    for cap in re_direct_exact_block.captures_iter(pac_content) {
        for kv in re_obj_key_only.captures_iter(&cap[1]) {
            if let Some((rt, pat)) = classify_exact_host_or_ip(&kv[1]) {
                push_unique(&mut rules, &mut seen, rt, pat, RuleAction::Direct);
            }
        }
    }

    for cap in re_direct_suffix_block.captures_iter(pac_content) {
        for item in re_str_item.captures_iter(&cap[1]) {
            let domain = normalize_domain(&item[1]);
            if !domain.is_empty() && domain.contains('.') {
                push_unique(
                    &mut rules,
                    &mut seen,
                    RuleType::DomainSuffix,
                    domain,
                    RuleAction::Direct,
                );
            }
        }
    }

    for cap in re_exact_proxy_block.captures_iter(pac_content) {
        for kv in re_obj_kv.captures_iter(&cap[1]) {
            let action = action_from_return_value(&kv[2]);
            if let Some((rt, pat)) = classify_exact_host_or_ip(&kv[1]) {
                push_unique(&mut rules, &mut seen, rt, pat, action);
            }
        }
    }

    for cap in re_suffix_proxy_block.captures_iter(pac_content) {
        for pair in re_pair_item.captures_iter(&cap[1]) {
            let domain = normalize_domain(&pair[1]);
            let action = action_from_return_value(&pair[2]);
            if !domain.is_empty() && domain.contains('.') {
                push_unique(&mut rules, &mut seen, RuleType::DomainSuffix, domain, action);
            }
        }
    }

    for cap in re_cidr_proxy_block.captures_iter(pac_content) {
        for pair in re_pair_item.captures_iter(&cap[1]) {
            let action = action_from_return_value(&pair[2]);
            if let Some(net) = parse_ip_cidr(&pair[1]) {
                push_unique(&mut rules, &mut seen, RuleType::IpCidr, net.to_string(), action);
            }
        }
    }

    // 2. Mei PAC CIDR lines:
    //    if (matchIpv4Cidr(pip, 2927641549, 4294967295)) { return "PROXY 127.0.0.1:17890"; } // 174.127.195.205/32
    //    if (matchIpv4Cidr(dip, ...)) { return "DIRECT"; } // 1.2.3.4/32
    let re_mei_cidr = Regex::new(
        r#"if\s*\(\s*matchIpv4Cidr\(\s*(?:pip|dip)\s*,[^)]*\)\s*\)\s*\{\s*return\s+["']([^"']+)["']\s*;\s*\}\s*//\s*([0-9a-fA-F.:/]+)"#,
    )
    .unwrap();

    // 3. SwitchyOmega & regex PAC rules:
    //    if (/(?:^|\.)example\.com$/.test(host)) return "+日常通道";
    //    if (/^gemini\.google\.com$/.test(host)) return "+日常通道";
    //    if (/^174\.127\.195\.205$/.test(host)) return "+日常通道";
    //    if (/cloud\.dify\.ai$/.test(host)) return "+日常通道";
    let re_omega_regex = Regex::new(
        r#"if\s*\(\s*/([^/\n]+)/[a-zA-Z]*\.test\(\s*(?:host|h)\s*\)\s*\)\s*\{?\s*return\s+["']([^"']+)["']"#,
    )
    .unwrap();

    // 4. Standard PAC rules:
    //    dnsDomainIs(host, ".example.com") ... return "..."
    //    shExpMatch(host, "*.example.com") ... return "..."
    //    host === "example.com" / host == "example.com" ... return "..."
    let re_dns_domain_is = Regex::new(
        r#"dnsDomainIs\(\s*(?:host|h)\s*,\s*["']([^"']+)["']\s*\)[^{;\n]*\{?\s*return\s+["']([^"']+)["']"#,
    )
    .unwrap();
    let re_sh_exp_match = Regex::new(
        r#"shExpMatch\(\s*(?:host|h)\s*,\s*["']([^"']+)["']\s*\)[^{;\n]*\{?\s*return\s+["']([^"']+)["']"#,
    )
    .unwrap();
    let re_host_eq = Regex::new(
        r#"(?:host|h)\s*===?\s*["']([^"']+)["'][^{;\n]*\{?\s*return\s+["']([^"']+)["']"#,
    )
    .unwrap();

    for line in pac_content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("//") {
            continue;
        }

        if let Some(cap) = re_mei_cidr.captures(trimmed) {
            let action = action_from_return_value(&cap[1]);
            if let Some(net) = parse_ip_cidr(&cap[2]) {
                push_unique(&mut rules, &mut seen, RuleType::IpCidr, net.to_string(), action);
            }
            continue;
        }

        if let Some(cap) = re_omega_regex.captures(trimmed) {
            let body = &cap[1];
            let action = action_from_return_value(&cap[2]);

            if let Some(rest) = body
                .strip_prefix(r"(?:^|\.)")
                .and_then(|s| s.strip_suffix('$'))
            {
                if let Some(domain) = unescape_regex_host(rest) {
                    if domain.contains('.') {
                        push_unique(
                            &mut rules,
                            &mut seen,
                            RuleType::DomainSuffix,
                            domain,
                            action,
                        );
                    }
                }
            } else if let Some(rest) = body.strip_prefix('^').and_then(|s| s.strip_suffix('$')) {
                if let Some(host_or_ip) = unescape_regex_host(rest) {
                    if let Some((rt, pat)) = classify_exact_host_or_ip(&host_or_ip) {
                        push_unique(&mut rules, &mut seen, rt, pat, action);
                    }
                }
            } else if let Some(rest) = body.strip_suffix('$') {
                if let Some(domain) = unescape_regex_host(rest) {
                    if domain.contains('.') {
                        push_unique(
                            &mut rules,
                            &mut seen,
                            RuleType::DomainSuffix,
                            domain,
                            action,
                        );
                    }
                }
            }
            continue;
        }

        if let Some(cap) = re_dns_domain_is.captures(trimmed) {
            let domain = normalize_domain(&cap[1]);
            let action = action_from_return_value(&cap[2]);
            if !domain.is_empty() && domain.contains('.') {
                push_unique(&mut rules, &mut seen, RuleType::DomainSuffix, domain, action);
            }
            continue;
        }

        if let Some(cap) = re_sh_exp_match.captures(trimmed) {
            let raw = cap[1].trim();
            let action = action_from_return_value(&cap[2]);
            if let Some(suffix) = raw.strip_prefix("*.") {
                let domain = normalize_domain(suffix);
                if !domain.is_empty() && domain.contains('.') {
                    push_unique(&mut rules, &mut seen, RuleType::DomainSuffix, domain, action);
                }
            } else if !raw.contains('*') && !raw.contains('?') {
                if let Some((rt, pat)) = classify_exact_host_or_ip(raw) {
                    push_unique(&mut rules, &mut seen, rt, pat, action);
                }
            }
            continue;
        }

        if let Some(cap) = re_host_eq.captures(trimmed) {
            let action = action_from_return_value(&cap[2]);
            if let Some((rt, pat)) = classify_exact_host_or_ip(&cap[1]) {
                push_unique(&mut rules, &mut seen, rt, pat, action);
            }
        }
    }

    rules
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AppGroup, ProxyMode, ProxyProtocol, RuleItem, RuleSource};
    use crate::pac::compiler::{compile_pac, PacCompileInput, ProxyTarget};
    use std::collections::BTreeMap;

    #[test]
    fn test_parse_switchy_omega_pac_rules() {
        let pac = r#"
var FindProxyForURL = function(init, profiles) {
    return function(url, host) {
        "use strict";
        var result = init, scheme = url.substr(0, url.indexOf(":"));
        do {
            result = profiles[result];
            if (typeof result === "function") result = result(url, host, scheme);
        } while (typeof result !== "string" || result.charCodeAt(0) === 43);
        return result;
    };
}("+auto switch", {
    "+auto switch": function(url, host, scheme) {
        "use strict";
        if (/(?:^|\.)shopify\.com$/.test(host)) return "+日常通道";
        if (/(?:^|\.)Shopify\.COM$/.test(host)) return "+日常通道";
        if (/(?:^|\.)internal\.corp\.com$/.test(host)) return "DIRECT";
        if (/^gemini\.google\.com$/.test(host)) return "+日常通道";
        if (/^174\.127\.195\.205$/.test(host)) return "+日常通道";
        if (/^127\.0\.0\.1$/.test(host)) return "DIRECT";
        if (/^localhost$/.test(host)) return "DIRECT";
        if (/cloud\.dify\.ai$/.test(host)) return "+日常通道";
        return "DIRECT";
    }
});
"#;

        let parsed = parse_pac_rules(pac);
        assert_eq!(
            parsed,
            vec![
                ParsedPacRule {
                    rule_type: RuleType::DomainSuffix,
                    pattern: "shopify.com".to_string(),
                    action: RuleAction::Proxy,
                },
                ParsedPacRule {
                    rule_type: RuleType::DomainSuffix,
                    pattern: "internal.corp.com".to_string(),
                    action: RuleAction::Direct,
                },
                ParsedPacRule {
                    rule_type: RuleType::DomainExact,
                    pattern: "gemini.google.com".to_string(),
                    action: RuleAction::Proxy,
                },
                ParsedPacRule {
                    rule_type: RuleType::IpCidr,
                    pattern: "174.127.195.205/32".to_string(),
                    action: RuleAction::Proxy,
                },
                ParsedPacRule {
                    rule_type: RuleType::DomainSuffix,
                    pattern: "cloud.dify.ai".to_string(),
                    action: RuleAction::Proxy,
                },
            ]
        );
    }

    #[test]
    fn test_parse_standard_pac_rules() {
        let pac = r#"
function FindProxyForURL(url, host) {
    if (host === "localhost" || host == "127.0.0.1") return "DIRECT";
    if (dnsDomainIs(host, ".openai.com")) return "PROXY 127.0.0.1:7890";
    if (shExpMatch(host, "*.claude.ai")) return "PROXY 127.0.0.1:7890";
    if (host === "api.github.com") return "PROXY 127.0.0.1:7890";
    if (host == "cn.example.org") return "DIRECT";
    return "DIRECT";
}
"#;
        let parsed = parse_pac_rules(pac);
        assert_eq!(
            parsed,
            vec![
                ParsedPacRule {
                    rule_type: RuleType::DomainSuffix,
                    pattern: "openai.com".to_string(),
                    action: RuleAction::Proxy,
                },
                ParsedPacRule {
                    rule_type: RuleType::DomainSuffix,
                    pattern: "claude.ai".to_string(),
                    action: RuleAction::Proxy,
                },
                ParsedPacRule {
                    rule_type: RuleType::DomainExact,
                    pattern: "api.github.com".to_string(),
                    action: RuleAction::Proxy,
                },
                ParsedPacRule {
                    rule_type: RuleType::DomainExact,
                    pattern: "cn.example.org".to_string(),
                    action: RuleAction::Direct,
                },
            ]
        );
    }

    #[test]
    fn test_parse_mei_pac_exported_script_roundtrip() {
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
                id: "g1".to_string(),
                name: "Test".to_string(),
                category: "dev".to_string(),
                icon: None,
                enabled: true,
                is_preset: false,
                target_id: None,
                rules: vec![
                    RuleItem {
                        id: "r1".to_string(),
                        rule_type: RuleType::DomainExact,
                        pattern: "direct.example.com".to_string(),
                        action: RuleAction::Direct,
                        enabled: true,
                        target_id: None,
                        source: RuleSource::Manual,
                        note: None,
                    },
                    RuleItem {
                        id: "r2".to_string(),
                        rule_type: RuleType::DomainSuffix,
                        pattern: "corp.local.org".to_string(),
                        action: RuleAction::Direct,
                        enabled: true,
                        target_id: None,
                        source: RuleSource::Manual,
                        note: None,
                    },
                    RuleItem {
                        id: "r3".to_string(),
                        rule_type: RuleType::DomainExact,
                        pattern: "gemini.google.com".to_string(),
                        action: RuleAction::Proxy,
                        enabled: true,
                        target_id: None,
                        source: RuleSource::Manual,
                        note: None,
                    },
                    RuleItem {
                        id: "r4".to_string(),
                        rule_type: RuleType::DomainSuffix,
                        pattern: "github.com".to_string(),
                        action: RuleAction::Proxy,
                        enabled: true,
                        target_id: None,
                        source: RuleSource::Manual,
                        note: None,
                    },
                    RuleItem {
                        id: "r5".to_string(),
                        rule_type: RuleType::IpCidr,
                        pattern: "174.127.195.205/32".to_string(),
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

        let script = compile_pac(&input);
        let parsed = parse_pac_rules(&script);

        assert!(parsed.contains(&ParsedPacRule {
            rule_type: RuleType::DomainExact,
            pattern: "direct.example.com".to_string(),
            action: RuleAction::Direct,
        }));
        assert!(parsed.contains(&ParsedPacRule {
            rule_type: RuleType::DomainSuffix,
            pattern: "corp.local.org".to_string(),
            action: RuleAction::Direct,
        }));
        assert!(parsed.contains(&ParsedPacRule {
            rule_type: RuleType::DomainExact,
            pattern: "gemini.google.com".to_string(),
            action: RuleAction::Proxy,
        }));
        assert!(parsed.contains(&ParsedPacRule {
            rule_type: RuleType::DomainSuffix,
            pattern: "github.com".to_string(),
            action: RuleAction::Proxy,
        }));
        assert!(parsed.contains(&ParsedPacRule {
            rule_type: RuleType::IpCidr,
            pattern: "174.127.195.205/32".to_string(),
            action: RuleAction::Proxy,
        }));
        assert_eq!(parsed.len(), 5);
    }
}
