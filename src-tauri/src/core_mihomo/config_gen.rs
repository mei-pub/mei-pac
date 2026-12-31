use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::net::IpAddr;

use ipnet::IpNet;
use regex::RegexBuilder;
use serde_json::{json, Map, Value};

use crate::core_mihomo::subscription::{namespace_name, UnifiedNode, UnifiedNodePool};
use crate::model::{
    AppGroup, ChannelKind, ChannelStrategy, ListenPolicy, NodeRef, RuleAction, RuleType,
    StrategyChannel,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigGenError {
    EmptySecret,
    InvalidPort(u16),
    DuplicatePort(u16),
    YamlSerialize(String),
}

impl fmt::Display for ConfigGenError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptySecret => write!(f, "Mihomo controller secret must not be empty"),
            Self::InvalidPort(port) => write!(f, "invalid port: {port}"),
            Self::DuplicatePort(port) => write!(f, "duplicate port allocation: {port}"),
            Self::YamlSerialize(msg) => write!(f, "failed to serialize Mihomo YAML: {msg}"),
        }
    }
}

impl std::error::Error for ConfigGenError {}

pub const BROWSER_LISTENER_NAME: &str = "browser_port";

pub fn channel_group_name(channel_id: &str) -> String {
    format!("ch_{channel_id}")
}

pub fn standalone_listener_name(channel_id: &str) -> String {
    format!("standalone_{channel_id}")
}

pub fn sanitize_provider_filename(provider_key: &str) -> String {
    let mut sanitized: String = provider_key
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    if sanitized.is_empty() {
        sanitized.push_str("provider");
    }
    sanitized
}

fn provider_subscription_id(namespaced_key: &str) -> Option<&str> {
    namespaced_key
        .strip_prefix("sub_")
        .and_then(|rest| rest.split_once("::"))
        .map(|(sub_id, _)| sub_id)
}

fn normalize_domain(pattern: &str) -> String {
    pattern
        .trim()
        .trim_start_matches("*.")
        .trim_start_matches('.')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

fn extract_host_from_url_pattern(pattern: &str) -> Option<String> {
    let trimmed = pattern.trim();
    let without_scheme = if let Some((_, rest)) = trimmed.split_once("://") {
        rest
    } else {
        trimmed
    };
    let authority = without_scheme.split('/').next()?.trim();
    let host_only = authority.split(':').next()?.trim();
    if host_only.is_empty() || host_only == "*" {
        None
    } else {
        Some(host_only.to_ascii_lowercase())
    }
}

fn parse_ip_cidr(pattern: &str) -> Option<IpNet> {
    let trimmed = pattern.trim();
    if let Ok(net) = trimmed.parse::<IpNet>() {
        return Some(net.trunc());
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return Some(IpNet::from(ip));
    }
    None
}

fn format_ip_cidr_rule(net: IpNet, target: &str) -> String {
    match net {
        IpNet::V4(_) => format!("IP-CIDR,{net},{target},no-resolve"),
        IpNet::V6(_) => format!("IP-CIDR6,{net},{target},no-resolve"),
    }
}

fn matches_keyword_filter(keyword: Option<&str>, original_name: &str, namespaced_name: &str) -> bool {
    let Some(kw) = keyword.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    if let Ok(re) = RegexBuilder::new(kw).case_insensitive(true).build() {
        re.is_match(original_name) || re.is_match(namespaced_name)
    } else {
        let kw_lower = kw.to_lowercase();
        original_name.to_lowercase().contains(&kw_lower)
            || namespaced_name.to_lowercase().contains(&kw_lower)
    }
}

fn find_node_in_pool(pool: &UnifiedNodePool, node_ref: &NodeRef) -> Option<String> {
    let prefix = format!("sub_{}::", node_ref.subscription_id);
    let expected = if node_ref.node_name.starts_with(&prefix) {
        node_ref.node_name.clone()
    } else {
        namespace_name(&node_ref.subscription_id, &node_ref.node_name)
    };
    pool.nodes
        .iter()
        .find(|node| {
            node.namespaced_name == expected
                || (node.subscription_id == node_ref.subscription_id
                    && (node.original_name == node_ref.node_name
                        || node.namespaced_name == node_ref.node_name))
        })
        .map(|node| node.namespaced_name.clone())
}

fn promote_to_front(list: &mut Vec<String>, target: String) {
    if let Some(pos) = list.iter().position(|item| item == &target) {
        if pos > 0 {
            let item = list.remove(pos);
            list.insert(0, item);
        }
    } else {
        list.insert(0, target);
    }
}

fn is_node_excluded(channel: &StrategyChannel, node: &UnifiedNode) -> bool {
    if !matches!(
        channel.strategy,
        ChannelStrategy::Fastest { .. } | ChannelStrategy::QuotaFirst { .. }
    ) {
        return false;
    }
    channel.excluded_nodes.iter().any(|excluded| {
        let prefix = format!("sub_{}::", excluded.subscription_id);
        let expected = if excluded.node_name.starts_with(&prefix) {
            excluded.node_name.clone()
        } else {
            namespace_name(&excluded.subscription_id, &excluded.node_name)
        };
        node.namespaced_name == expected
            || (node.subscription_id == excluded.subscription_id
                && (node.original_name == excluded.node_name
                    || node.namespaced_name == excluded.node_name))
    })
}

fn push_unique(bucket: &mut Vec<String>, seen: &mut HashSet<String>, rule: String) {
    if seen.insert(rule.clone()) {
        bucket.push(rule);
    }
}

fn format_browser_and_rule(inner_clause: &str, target: &str) -> String {
    format!("AND,((IN-NAME,{BROWSER_LISTENER_NAME}),({inner_clause})),{target}")
}

fn format_browser_ip_cidr_rule(net: IpNet, target: &str) -> String {
    match net {
        IpNet::V4(_) => format_browser_and_rule(&format!("IP-CIDR,{net},no-resolve"), target),
        IpNet::V6(_) => format_browser_and_rule(&format!("IP-CIDR6,{net},no-resolve"), target),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MihomoExtraOptions {
    pub tun_enabled: bool,
    pub tun_stack: String,
    pub tun_dns_hijack: bool,
    pub ipv6_enabled: bool,
    pub browser_port: Option<u16>,
    pub browser_listen: ListenPolicy,
    pub browser_groups: Vec<AppGroup>,
    pub main_fallback_direct: bool,
    pub force_direct_mode: bool,
}

impl Default for MihomoExtraOptions {
    fn default() -> Self {
        Self {
            tun_enabled: false,
            tun_stack: "mixed".to_string(),
            tun_dns_hijack: true,
            ipv6_enabled: false,
            browser_port: None,
            browser_listen: ListenPolicy::LoopbackOnly,
            browser_groups: Vec::new(),
            main_fallback_direct: false,
            force_direct_mode: false,
        }
    }
}

pub fn generate_mihomo_config(
    pool: &UnifiedNodePool,
    channels: &[StrategyChannel],
    groups: &[AppGroup],
    main_port: u16,
    main_listen: ListenPolicy,
    controller_port: u16,
    secret: &str,
) -> Result<String, ConfigGenError> {
    generate_mihomo_config_with_options(
        pool,
        channels,
        groups,
        main_port,
        main_listen,
        controller_port,
        secret,
        &MihomoExtraOptions::default(),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn generate_mihomo_config_with_options(
    pool: &UnifiedNodePool,
    channels: &[StrategyChannel],
    groups: &[AppGroup],
    main_port: u16,
    main_listen: ListenPolicy,
    controller_port: u16,
    secret: &str,
    opts: &MihomoExtraOptions,
) -> Result<String, ConfigGenError> {
    if secret.trim().is_empty() {
        return Err(ConfigGenError::EmptySecret);
    }
    if main_port == 0 {
        return Err(ConfigGenError::InvalidPort(0));
    }
    if controller_port == 0 {
        return Err(ConfigGenError::InvalidPort(0));
    }

    let mut used_ports: HashSet<u16> = HashSet::new();
    used_ports.insert(main_port);
    if !used_ports.insert(controller_port) {
        return Err(ConfigGenError::DuplicatePort(controller_port));
    }

    if let Some(browser_port) = opts.browser_port {
        if browser_port == 0 {
            return Err(ConfigGenError::InvalidPort(0));
        }
        if !used_ports.insert(browser_port) {
            return Err(ConfigGenError::DuplicatePort(browser_port));
        }
    }

    let enabled_channels: Vec<&StrategyChannel> = channels.iter().filter(|c| c.enabled).collect();
    for ch in &enabled_channels {
        if let ChannelKind::StandalonePort { port, .. } = &ch.channel_kind {
            if *port == 0 {
                return Err(ConfigGenError::InvalidPort(0));
            }
            if !used_ports.insert(*port) {
                return Err(ConfigGenError::DuplicatePort(*port));
            }
        }
    }

    let mut root = Map::new();
    root.insert("mixed-port".to_string(), json!(main_port));
    root.insert(
        "bind-address".to_string(),
        json!(main_listen.bind_ip().to_string()),
    );
    root.insert(
        "allow-lan".to_string(),
        json!(!matches!(main_listen, ListenPolicy::LoopbackOnly)),
    );
    root.insert("mode".to_string(), json!("rule"));
    root.insert("log-level".to_string(), json!("info"));
    root.insert("find-process-mode".to_string(), json!("always"));
    root.insert("ipv6".to_string(), json!(opts.ipv6_enabled));
    // Security red line: external-controller MUST ALWAYS bind loopback 127.0.0.1.
    root.insert(
        "external-controller".to_string(),
        json!(format!("127.0.0.1:{controller_port}")),
    );
    root.insert("secret".to_string(), json!(secret));

    if opts.tun_enabled {
        let stack = if opts.tun_stack.trim().is_empty() {
            "mixed"
        } else {
            opts.tun_stack.trim()
        };
        let mut tun_obj = Map::new();
        tun_obj.insert("enable".to_string(), json!(true));
        tun_obj.insert("stack".to_string(), json!(stack));
        tun_obj.insert("auto-route".to_string(), json!(true));
        tun_obj.insert("auto-detect-interface".to_string(), json!(true));
        if opts.tun_dns_hijack {
            tun_obj.insert("dns-hijack".to_string(), json!(["any:53"]));
        }
        root.insert("tun".to_string(), Value::Object(tun_obj));
        root.insert(
            "dns".to_string(),
            json!({
                "enable": true,
                "enhanced-mode": "redir-host",
                "default-nameserver": ["system", "223.5.5.5", "119.29.29.29"],
                "nameserver": [
                    "system",
                    "https://dns.alidns.com/dns-query",
                    "https://doh.pub/dns-query"
                ]
            }),
        );
        root.insert(
            "sniffer".to_string(),
            json!({
                "enable": true,
                "parse-pure-ip": true,
                "sniff": {
                    "HTTP": { "ports": [80, "8080-8880"] },
                    "TLS": { "ports": [443, 8443] }
                }
            }),
        );
    }

    let proxies: Vec<Value> = pool.nodes.iter().map(|n| n.raw_proxy.clone()).collect();
    root.insert("proxies".to_string(), Value::Array(proxies));

    if !pool.proxy_providers.is_empty() {
        let mut isolated_providers: BTreeMap<String, Value> = BTreeMap::new();
        for (key, val) in &pool.proxy_providers {
            let mut provider = val.clone();
            let isolated_path = format!("./providers/{}.yaml", sanitize_provider_filename(key));
            if let Some(obj) = provider.as_object_mut() {
                obj.insert("path".to_string(), Value::String(isolated_path));
            }
            isolated_providers.insert(key.clone(), provider);
        }
        let providers_val = serde_json::to_value(isolated_providers)
            .map_err(|e| ConfigGenError::YamlSerialize(e.to_string()))?;
        root.insert("proxy-providers".to_string(), providers_val);
    }

    let mut proxy_groups: Vec<Value> = Vec::with_capacity(enabled_channels.len());
    let mut listeners: Vec<Value> = Vec::new();
    let mut enabled_channel_ids: HashSet<&str> = HashSet::with_capacity(enabled_channels.len());

    for ch in &enabled_channels {
        enabled_channel_ids.insert(ch.id.as_str());
        let group_name = channel_group_name(&ch.id);

        let mut member_proxies: Vec<String> = pool
            .nodes
            .iter()
            .filter(|node| {
                (ch.subscription_ids.is_empty()
                    || ch.subscription_ids.contains(&node.subscription_id))
                    && matches_keyword_filter(
                        ch.keyword_filter.as_deref(),
                        &node.original_name,
                        &node.namespaced_name,
                    )
                    && !is_node_excluded(ch, node)
            })
            .map(|node| node.namespaced_name.clone())
            .collect();
        // Append REJECT as a selectable member for fixed-node anti-drift blocking.
        member_proxies.push("REJECT".to_string());

        // For Fixed strategy, place the locked node (or fallback / REJECT when missing) at index 0
        // so Mihomo NEVER defaults to an unrelated or dead node during startup or hot-reload.
        if let ChannelStrategy::Fixed {
            node_ref,
            block_on_missing,
            fallback_node,
        } = &ch.strategy
        {
            if let Some(locked) = find_node_in_pool(pool, node_ref) {
                promote_to_front(&mut member_proxies, locked);
            } else if let Some(fb) = fallback_node
                .as_ref()
                .and_then(|f| find_node_in_pool(pool, f))
            {
                promote_to_front(&mut member_proxies, fb);
            } else if *block_on_missing {
                promote_to_front(&mut member_proxies, "REJECT".to_string());
            }
        }

        let matched_providers: Vec<String> = pool
            .proxy_providers
            .keys()
            .filter(|key| {
                ch.subscription_ids.is_empty()
                    || provider_subscription_id(key)
                        .map(|sid| ch.subscription_ids.iter().any(|allowed| allowed == sid))
                        .unwrap_or(false)
            })
            .cloned()
            .collect();

        let mut group_obj = Map::new();
        group_obj.insert("name".to_string(), json!(group_name));
        group_obj.insert("type".to_string(), json!("select"));
        group_obj.insert("proxies".to_string(), json!(member_proxies));
        if !matched_providers.is_empty() {
            group_obj.insert("use".to_string(), json!(matched_providers));
        }
        proxy_groups.push(Value::Object(group_obj));

        if let ChannelKind::StandalonePort {
            port,
            listen_policy,
        } = &ch.channel_kind
        {
            let effective_listen = listen_policy.as_ref().unwrap_or(&main_listen);
            listeners.push(json!({
                "name": standalone_listener_name(&ch.id),
                "type": "mixed",
                "port": port,
                "listen": effective_listen.bind_ip().to_string(),
                "proxy": group_name,
            }));
        }
    }

    root.insert("proxy-groups".to_string(), Value::Array(proxy_groups));

    if let Some(browser_port) = opts.browser_port {
        listeners.push(json!({
            "name": BROWSER_LISTENER_NAME,
            "type": "mixed",
            "port": browser_port,
            "listen": opts.browser_listen.bind_ip().to_string(),
        }));
    }

    if !listeners.is_empty() {
        root.insert("listeners".to_string(), Value::Array(listeners));
    }

    let enabled_browser_channel_ids: HashSet<&str> = enabled_channels
        .iter()
        .filter(|ch| matches!(ch.channel_kind, ChannelKind::BrowserPort))
        .map(|ch| ch.id.as_str())
        .collect();

    let browser_default_target = enabled_channels
        .iter()
        .find(|ch| matches!(ch.channel_kind, ChannelKind::BrowserPort))
        .map(|ch| channel_group_name(&ch.id))
        .unwrap_or_else(|| "DIRECT".to_string());

    let mut browser_rules: Vec<String> = Vec::new();
    if opts.browser_port.is_some() {
        let mut b_direct: Vec<String> = Vec::new();
        let mut b_exact: Vec<String> = Vec::new();
        let mut b_suffix: Vec<String> = Vec::new();
        let mut b_ip: Vec<String> = Vec::new();
        let mut b_seen: HashSet<String> = HashSet::new();

        for group in opts.browser_groups.iter().filter(|g| g.enabled) {
            for rule in group.rules.iter().filter(|r| r.enabled) {
                let target: String = match rule.action {
                    RuleAction::Direct => "DIRECT".to_string(),
                    RuleAction::Proxy => {
                        let candidate = rule.target_id.as_deref().or(group.target_id.as_deref());
                        match candidate {
                            Some(tid) if enabled_browser_channel_ids.contains(tid) => {
                                channel_group_name(tid)
                            }
                            _ => browser_default_target.clone(),
                        }
                    }
                };

                match (rule.action, rule.rule_type) {
                    (RuleAction::Direct, RuleType::DomainExact) => {
                        let dom = normalize_domain(&rule.pattern);
                        if !dom.is_empty() {
                            push_unique(
                                &mut b_direct,
                                &mut b_seen,
                                format_browser_and_rule(&format!("DOMAIN,{dom}"), "DIRECT"),
                            );
                        }
                    }
                    (RuleAction::Direct, RuleType::DomainSuffix) => {
                        let dom = normalize_domain(&rule.pattern);
                        if !dom.is_empty() {
                            push_unique(
                                &mut b_direct,
                                &mut b_seen,
                                format_browser_and_rule(&format!("DOMAIN-SUFFIX,{dom}"), "DIRECT"),
                            );
                        }
                    }
                    (RuleAction::Direct, RuleType::IpCidr) => {
                        if let Some(net) = parse_ip_cidr(&rule.pattern) {
                            push_unique(
                                &mut b_direct,
                                &mut b_seen,
                                format_browser_ip_cidr_rule(net, "DIRECT"),
                            );
                        }
                    }
                    (RuleAction::Proxy, RuleType::DomainExact) => {
                        let dom = normalize_domain(&rule.pattern);
                        if !dom.is_empty() {
                            push_unique(
                                &mut b_exact,
                                &mut b_seen,
                                format_browser_and_rule(&format!("DOMAIN,{dom}"), &target),
                            );
                        }
                    }
                    (RuleAction::Proxy, RuleType::DomainSuffix) => {
                        let dom = normalize_domain(&rule.pattern);
                        if !dom.is_empty() {
                            push_unique(
                                &mut b_suffix,
                                &mut b_seen,
                                format_browser_and_rule(&format!("DOMAIN-SUFFIX,{dom}"), &target),
                            );
                        }
                    }
                    (RuleAction::Proxy, RuleType::IpCidr) => {
                        if let Some(net) = parse_ip_cidr(&rule.pattern) {
                            push_unique(
                                &mut b_ip,
                                &mut b_seen,
                                format_browser_ip_cidr_rule(net, &target),
                            );
                        }
                    }
                    (_, RuleType::UrlPattern) => {
                        // Extract host from URL pattern if possible for L4 browser port routing
                        if let Some(host_pat) = extract_host_from_url_pattern(&rule.pattern) {
                            if let Some(suffix) = host_pat.strip_prefix("*.") {
                                let dom = normalize_domain(suffix);
                                if !dom.is_empty() {
                                    let bucket = if rule.action == RuleAction::Direct {
                                        &mut b_direct
                                    } else {
                                        &mut b_suffix
                                    };
                                    push_unique(
                                        bucket,
                                        &mut b_seen,
                                        format_browser_and_rule(
                                            &format!("DOMAIN-SUFFIX,{dom}"),
                                            &target,
                                        ),
                                    );
                                }
                            } else {
                                let dom = normalize_domain(&host_pat);
                                if !dom.is_empty() {
                                    let bucket = if rule.action == RuleAction::Direct {
                                        &mut b_direct
                                    } else {
                                        &mut b_exact
                                    };
                                    push_unique(
                                        bucket,
                                        &mut b_seen,
                                        format_browser_and_rule(
                                            &format!("DOMAIN,{dom}"),
                                            &target,
                                        ),
                                    );
                                }
                            }
                        }
                    }
                    (_, RuleType::ProcessName) => {
                        // Browser port rules are host-based; process rules apply at main router layer.
                    }
                }
            }
        }

        browser_rules.extend(b_direct);
        browser_rules.extend(b_exact);
        browser_rules.extend(b_suffix);
        browser_rules.extend(b_ip);
        // Whitelist-first fallback for browser dedicated port: unmatched browser traffic goes DIRECT
        browser_rules.push(format!("IN-NAME,{BROWSER_LISTENER_NAME},DIRECT"));
    }

    let default_target = enabled_channels
        .iter()
        .find(|ch| matches!(ch.channel_kind, ChannelKind::MainPort))
        .or_else(|| {
            enabled_channels
                .iter()
                .find(|ch| !matches!(ch.channel_kind, ChannelKind::BrowserPort))
        })
        .map(|ch| channel_group_name(&ch.id))
        .unwrap_or_else(|| "DIRECT".to_string());

    let mut direct_rules: Vec<String> = Vec::new();
    let mut exact_proxy_rules: Vec<String> = Vec::new();
    let mut suffix_proxy_rules: Vec<String> = Vec::new();
    let mut ip_proxy_rules: Vec<String> = Vec::new();
    let mut seen_rules: HashSet<String> = HashSet::new();

    if opts.tun_enabled {
        // Prevent DNS/routing loops with local network filter extensions (e.g. AdGuard for Mac).
        for proc_name in [
            "com.adguard.mac.adguard.network-extension",
            "AdGuard",
        ] {
            push_unique(
                &mut direct_rules,
                &mut seen_rules,
                format!("PROCESS-NAME,{proc_name},DIRECT"),
            );
        }
    }

    for group in groups.iter().filter(|g| g.enabled) {
        for rule in group.rules.iter().filter(|r| r.enabled) {
            let target: String = match rule.action {
                RuleAction::Direct => "DIRECT".to_string(),
                RuleAction::Proxy => {
                    let candidate = rule.target_id.as_deref().or(group.target_id.as_deref());
                    match candidate {
                        Some(tid) if enabled_channel_ids.contains(tid) => channel_group_name(tid),
                        _ => default_target.clone(),
                    }
                }
            };

            match (rule.action, rule.rule_type) {
                (RuleAction::Direct, RuleType::DomainExact) => {
                    let dom = normalize_domain(&rule.pattern);
                    if !dom.is_empty() {
                        push_unique(
                            &mut direct_rules,
                            &mut seen_rules,
                            format!("DOMAIN,{dom},DIRECT"),
                        );
                    }
                }
                (RuleAction::Direct, RuleType::DomainSuffix) => {
                    let dom = normalize_domain(&rule.pattern);
                    if !dom.is_empty() {
                        push_unique(
                            &mut direct_rules,
                            &mut seen_rules,
                            format!("DOMAIN-SUFFIX,{dom},DIRECT"),
                        );
                    }
                }
                (RuleAction::Direct, RuleType::IpCidr) => {
                    if let Some(net) = parse_ip_cidr(&rule.pattern) {
                        push_unique(
                            &mut direct_rules,
                            &mut seen_rules,
                            format_ip_cidr_rule(net, "DIRECT"),
                        );
                    }
                }
                (RuleAction::Proxy, RuleType::DomainExact) => {
                    let dom = normalize_domain(&rule.pattern);
                    if !dom.is_empty() {
                        push_unique(
                            &mut exact_proxy_rules,
                            &mut seen_rules,
                            format!("DOMAIN,{dom},{target}"),
                        );
                    }
                }
                (RuleAction::Proxy, RuleType::DomainSuffix) => {
                    let dom = normalize_domain(&rule.pattern);
                    if !dom.is_empty() {
                        push_unique(
                            &mut suffix_proxy_rules,
                            &mut seen_rules,
                            format!("DOMAIN-SUFFIX,{dom},{target}"),
                        );
                    }
                }
                (RuleAction::Proxy, RuleType::IpCidr) => {
                    if let Some(net) = parse_ip_cidr(&rule.pattern) {
                        push_unique(
                            &mut ip_proxy_rules,
                            &mut seen_rules,
                            format_ip_cidr_rule(net, &target),
                        );
                    }
                }
                (RuleAction::Direct, RuleType::ProcessName) => {
                    let proc_name = rule.pattern.trim();
                    if !proc_name.is_empty() {
                        push_unique(
                            &mut direct_rules,
                            &mut seen_rules,
                            format!("PROCESS-NAME,{proc_name},DIRECT"),
                        );
                    }
                }
                (RuleAction::Proxy, RuleType::ProcessName) => {
                    let proc_name = rule.pattern.trim();
                    if !proc_name.is_empty() {
                        push_unique(
                            &mut exact_proxy_rules,
                            &mut seen_rules,
                            format!("PROCESS-NAME,{proc_name},{target}"),
                        );
                    }
                }
                (_, RuleType::UrlPattern) => {
                    // URL-path patterns are handled at PAC layer and omitted in Mihomo L4 rules.
                }
            }
        }
    }

    let mut rules: Vec<String> = Vec::with_capacity(
        browser_rules.len()
            + direct_rules.len()
            + exact_proxy_rules.len()
            + suffix_proxy_rules.len()
            + ip_proxy_rules.len()
            + 1,
    );
    rules.extend(browser_rules);
    if !opts.force_direct_mode {
        rules.extend(direct_rules);
        rules.extend(exact_proxy_rules);
        rules.extend(suffix_proxy_rules);
        rules.extend(ip_proxy_rules);
    }
    let final_match_target = if opts.force_direct_mode || opts.main_fallback_direct {
        "DIRECT"
    } else {
        default_target.as_str()
    };
    rules.push(format!("MATCH,{final_match_target}"));

    root.insert("rules".to_string(), json!(rules));

    serde_yaml::to_string(&Value::Object(root))
        .map_err(|e| ConfigGenError::YamlSerialize(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core_mihomo::subscription::{build_unified_node_pool, SubscriptionRecord};
    use crate::model::{
        ChannelKind, ChannelStrategy, NodeRef, RuleAction, RuleItem, RuleSource, RuleType,
    };
    use serde_json::json;
    use std::collections::BTreeMap;
    use std::net::{IpAddr, Ipv4Addr};

    fn sample_pool() -> UnifiedNodePool {
        let sub_a = SubscriptionRecord {
            id: "a".to_string(),
            name: "Sub A".to_string(),
            url: Some("https://a.example/sub.yaml".to_string()),
            enabled: true,
            proxies: vec![
                json!({
                    "name": "HK 01",
                    "type": "ss",
                    "server": "hk1.example.com",
                    "port": 443,
                    "cipher": "aes-256-gcm",
                    "password": "pw"
                }),
                json!({
                    "name": "US 01",
                    "type": "vmess",
                    "server": "us1.example.com",
                    "port": 443
                }),
            ],
            proxy_providers: BTreeMap::from([(
                "edge".to_string(),
                json!({
                    "type": "http",
                    "url": "https://a.example/provider.yaml",
                    "path": "./shared.yaml",
                    "interval": 3600
                }),
            )]),
            userinfo: None,
            manual_quota_gb: Some(100.0),
            last_updated: None,
            update_interval_mins: None,
        };

        let sub_b = SubscriptionRecord {
            id: "b".to_string(),
            name: "Sub B".to_string(),
            url: Some("https://b.example/sub.yaml".to_string()),
            enabled: true,
            proxies: vec![json!({
                "name": "JP 01",
                "type": "trojan",
                "server": "jp1.example.com",
                "port": 443,
                "password": "pw"
            })],
            proxy_providers: BTreeMap::from([(
                "edge".to_string(),
                json!({
                    "type": "http",
                    "url": "https://b.example/provider.yaml",
                    "path": "./shared.yaml",
                    "interval": 3600
                }),
            )]),
            userinfo: None,
            manual_quota_gb: Some(50.0),
            last_updated: None,
            update_interval_mins: None,
        };

        build_unified_node_pool(&[sub_a, sub_b])
    }

    #[test]
    fn test_config_gen_single_main_port_multi_strategy_and_optional_exposed_listeners() {
        let pool = sample_pool();
        let channels = vec![
            StrategyChannel {
                id: "fast".to_string(),
                name: "Fast Main".to_string(),
                enabled: true,
                channel_kind: ChannelKind::MainPort,
                strategy: ChannelStrategy::Fastest {
                    tolerance_ms: 80,
                    interval_secs: 300,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
            StrategyChannel {
                id: "ai_fixed".to_string(),
                name: "AI Fixed US".to_string(),
                enabled: true,
                channel_kind: ChannelKind::StandalonePort {
                    port: 17891,
                    listen_policy: Some(ListenPolicy::Custom(IpAddr::V4(Ipv4Addr::new(
                        192, 168, 1, 10,
                    )))),
                },
                strategy: ChannelStrategy::Fixed {
                    node_ref: NodeRef {
                        subscription_id: "a".to_string(),
                        node_name: "US 01".to_string(),
                    },
                    block_on_missing: true,
                    fallback_node: None,
                },
                subscription_ids: vec!["a".to_string()],
                keyword_filter: Some("US".to_string()),
                excluded_nodes: vec![],
            },
            StrategyChannel {
                id: "disabled_ch".to_string(),
                name: "Disabled".to_string(),
                enabled: false,
                channel_kind: ChannelKind::StandalonePort {
                    port: 17892,
                    listen_policy: None,
                },
                strategy: ChannelStrategy::QuotaFirst {
                    min_remaining_gb: 10.0,
                    interval_secs: 300,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
        ];

        let groups = vec![AppGroup {
            id: "ai".to_string(),
            name: "AI".to_string(),
            category: "ai".to_string(),
            icon: None,
            enabled: true,
            is_preset: false,
            target_id: Some("ai_fixed".to_string()),
            rules: vec![
                RuleItem {
                    id: "r1".to_string(),
                    rule_type: RuleType::DomainSuffix,
                    pattern: "openai.com".to_string(),
                    action: RuleAction::Proxy,
                    enabled: true,
                    target_id: None,
                    source: RuleSource::Manual,
                    note: None,
                },
                RuleItem {
                    id: "r2".to_string(),
                    rule_type: RuleType::DomainExact,
                    pattern: "status.openai.com".to_string(),
                    action: RuleAction::Direct,
                    enabled: true,
                    target_id: None,
                    source: RuleSource::Manual,
                    note: None,
                },
                RuleItem {
                    id: "r3".to_string(),
                    rule_type: RuleType::DomainExact,
                    pattern: "api.github.com".to_string(),
                    action: RuleAction::Proxy,
                    enabled: true,
                    target_id: Some("fast".to_string()),
                    source: RuleSource::Manual,
                    note: None,
                },
                RuleItem {
                    id: "r4".to_string(),
                    rule_type: RuleType::IpCidr,
                    pattern: "1.1.1.0/24".to_string(),
                    action: RuleAction::Proxy,
                    enabled: true,
                    target_id: Some("fast".to_string()),
                    source: RuleSource::Manual,
                    note: None,
                },
            ],
        }];

        let yaml_str = generate_mihomo_config(
            &pool,
            &channels,
            &groups,
            17890,
            ListenPolicy::LanAll,
            19090,
            "super-secret-token",
        )
        .expect("should generate valid Mihomo YAML");

        let parsed: serde_yaml::Value =
            serde_yaml::from_str(&yaml_str).expect("generated output must be valid YAML");

        // Top-level ports & security invariants
        assert_eq!(parsed["mixed-port"].as_u64(), Some(17890));
        assert_eq!(parsed["bind-address"].as_str(), Some("0.0.0.0"));
        assert_eq!(parsed["allow-lan"].as_bool(), Some(true));
        assert_eq!(parsed["mode"].as_str(), Some("rule"));
        assert_eq!(
            parsed["external-controller"].as_str(),
            Some("127.0.0.1:19090"),
            "external-controller must always bind loopback 127.0.0.1"
        );
        assert_eq!(parsed["secret"].as_str(), Some("super-secret-token"));

        // Proxy-providers disk path isolation
        let providers = parsed["proxy-providers"]
            .as_mapping()
            .expect("proxy-providers should be a mapping");
        let path_a = providers
            .get(serde_yaml::Value::String("sub_a::edge".to_string()))
            .and_then(|v| v.get("path"))
            .and_then(|v| v.as_str())
            .expect("sub_a::edge should have isolated path");
        let path_b = providers
            .get(serde_yaml::Value::String("sub_b::edge".to_string()))
            .and_then(|v| v.get("path"))
            .and_then(|v| v.as_str())
            .expect("sub_b::edge should have isolated path");
        assert!(path_a.starts_with("./providers/"));
        assert!(path_b.starts_with("./providers/"));
        assert_ne!(path_a, path_b);

        // Proxy-groups: one select group per enabled channel, with REJECT appended
        let proxy_groups = parsed["proxy-groups"]
            .as_sequence()
            .expect("proxy-groups should be a sequence");
        assert_eq!(proxy_groups.len(), 2);

        let ch_fast = &proxy_groups[0];
        assert_eq!(ch_fast["name"].as_str(), Some("ch_fast"));
        assert_eq!(ch_fast["type"].as_str(), Some("select"));
        let fast_proxies: Vec<&str> = ch_fast["proxies"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(
            fast_proxies,
            vec!["sub_a::HK 01", "sub_a::US 01", "sub_b::JP 01", "REJECT"]
        );
        let fast_use: Vec<&str> = ch_fast["use"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(fast_use, vec!["sub_a::edge", "sub_b::edge"]);

        let ch_ai = &proxy_groups[1];
        assert_eq!(ch_ai["name"].as_str(), Some("ch_ai_fixed"));
        assert_eq!(ch_ai["type"].as_str(), Some("select"));
        let ai_proxies: Vec<&str> = ch_ai["proxies"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(ai_proxies, vec!["sub_a::US 01", "REJECT"]);
        let ai_use: Vec<&str> = ch_ai["use"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(ai_use, vec!["sub_a::edge"]);

        // Listeners: ONLY enabled StandalonePort channels
        let listeners = parsed["listeners"]
            .as_sequence()
            .expect("listeners should exist for standalone channels");
        assert_eq!(listeners.len(), 1);
        assert_eq!(listeners[0]["name"].as_str(), Some("standalone_ai_fixed"));
        assert_eq!(listeners[0]["type"].as_str(), Some("mixed"));
        assert_eq!(listeners[0]["port"].as_u64(), Some(17891));
        assert_eq!(listeners[0]["listen"].as_str(), Some("192.168.1.10"));
        assert_eq!(listeners[0]["proxy"].as_str(), Some("ch_ai_fixed"));

        // Rules: Direct first, then DOMAIN, DOMAIN-SUFFIX, IP-CIDR, ending with MATCH
        let rules: Vec<&str> = parsed["rules"]
            .as_sequence()
            .expect("rules should be a sequence")
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(
            rules,
            vec![
                "DOMAIN,status.openai.com,DIRECT",
                "DOMAIN,api.github.com,ch_fast",
                "DOMAIN-SUFFIX,openai.com,ch_ai_fixed",
                "IP-CIDR,1.1.1.0/24,ch_fast,no-resolve",
                "MATCH,ch_fast",
            ]
        );
    }

    #[test]
    fn test_config_gen_rejects_duplicate_exposed_ports() {
        let pool = sample_pool();

        // Case 1: Two standalone channels claim the same port
        let dup_channels = vec![
            StrategyChannel {
                id: "c1".to_string(),
                name: "C1".to_string(),
                enabled: true,
                channel_kind: ChannelKind::StandalonePort {
                    port: 17895,
                    listen_policy: None,
                },
                strategy: ChannelStrategy::Fastest {
                    tolerance_ms: 80,
                    interval_secs: 300,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
            StrategyChannel {
                id: "c2".to_string(),
                name: "C2".to_string(),
                enabled: true,
                channel_kind: ChannelKind::StandalonePort {
                    port: 17895,
                    listen_policy: None,
                },
                strategy: ChannelStrategy::QuotaFirst {
                    min_remaining_gb: 10.0,
                    interval_secs: 300,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
        ];

        let err = generate_mihomo_config(
            &pool,
            &dup_channels,
            &[],
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-123",
        )
        .expect_err("should reject duplicate standalone ports");
        assert_eq!(err, ConfigGenError::DuplicatePort(17895));

        // Case 2: Standalone channel collides with main_port
        let collide_main = vec![StrategyChannel {
            id: "c1".to_string(),
            name: "C1".to_string(),
            enabled: true,
            channel_kind: ChannelKind::StandalonePort {
                port: 17890,
                listen_policy: None,
            },
            strategy: ChannelStrategy::Fastest {
                tolerance_ms: 80,
                interval_secs: 300,
            },
            subscription_ids: vec![],
            keyword_filter: None,
            excluded_nodes: vec![],
        }];

        let err2 = generate_mihomo_config(
            &pool,
            &collide_main,
            &[],
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-123",
        )
        .expect_err("should reject standalone port colliding with main_port");
        assert_eq!(err2, ConfigGenError::DuplicatePort(17890));

        // Case 3: Controller port collides with main_port
        let err3 = generate_mihomo_config(
            &pool,
            &[],
            &[],
            17890,
            ListenPolicy::LoopbackOnly,
            17890,
            "secret-123",
        )
        .expect_err("should reject controller port colliding with main_port");
        assert_eq!(err3, ConfigGenError::DuplicatePort(17890));

        // Case 4: Empty secret is rejected
        let err4 = generate_mihomo_config(
            &pool,
            &[],
            &[],
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "   ",
        )
        .expect_err("should reject empty secret");
        assert_eq!(err4, ConfigGenError::EmptySecret);
    }

    #[test]
    fn test_config_gen_loopback_defaults_and_empty_channels_match_direct() {
        let pool = build_unified_node_pool(&[]);
        let yaml_str = generate_mihomo_config(
            &pool,
            &[],
            &[],
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-abc",
        )
        .expect("should generate minimal config");

        let parsed: serde_yaml::Value = serde_yaml::from_str(&yaml_str).unwrap();
        assert_eq!(parsed["bind-address"].as_str(), Some("127.0.0.1"));
        assert_eq!(parsed["allow-lan"].as_bool(), Some(false));
        assert!(parsed.get("listeners").is_none());
        let rules: Vec<&str> = parsed["rules"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(rules, vec!["MATCH,DIRECT"]);
    }

    #[test]
    fn test_config_gen_emits_tun_and_ipv6_when_enabled() {
        let pool = sample_pool();
        let opts = MihomoExtraOptions {
            tun_enabled: true,
            tun_stack: "gvisor".to_string(),
            tun_dns_hijack: true,
            ipv6_enabled: true,
            ..Default::default()
        };
        let yaml_str = generate_mihomo_config_with_options(
            &pool,
            &[],
            &[],
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-tun",
            &opts,
        )
        .expect("should generate TUN + IPv6 config");

        let parsed: serde_yaml::Value = serde_yaml::from_str(&yaml_str).unwrap();
        assert_eq!(parsed["ipv6"].as_bool(), Some(true));
        assert_eq!(parsed["tun"]["enable"].as_bool(), Some(true));
        assert_eq!(parsed["tun"]["stack"].as_str(), Some("gvisor"));
        assert_eq!(parsed["tun"]["auto-route"].as_bool(), Some(true));
        assert_eq!(parsed["tun"]["auto-detect-interface"].as_bool(), Some(true));
        let hijack: Vec<&str> = parsed["tun"]["dns-hijack"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(hijack, vec!["any:53"]);
        assert_eq!(parsed["dns"]["enable"].as_bool(), Some(true));
        assert_eq!(parsed["dns"]["enhanced-mode"].as_str(), Some("redir-host"));
        assert_eq!(parsed["sniffer"]["enable"].as_bool(), Some(true));
    }

    #[test]
    fn test_config_gen_browser_port_multi_strategy_and_isolation() {
        let pool = sample_pool();
        let channels = vec![
            StrategyChannel {
                id: "main_fast".to_string(),
                name: "Main Fast".to_string(),
                enabled: true,
                channel_kind: ChannelKind::MainPort,
                strategy: ChannelStrategy::Fastest {
                    tolerance_ms: 80,
                    interval_secs: 300,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
            StrategyChannel {
                id: "br_daily".to_string(),
                name: "Browser Daily".to_string(),
                enabled: true,
                channel_kind: ChannelKind::BrowserPort,
                strategy: ChannelStrategy::Fastest {
                    tolerance_ms: 50,
                    interval_secs: 300,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
            StrategyChannel {
                id: "br_ai".to_string(),
                name: "Browser AI".to_string(),
                enabled: true,
                channel_kind: ChannelKind::BrowserPort,
                strategy: ChannelStrategy::Fixed {
                    node_ref: NodeRef {
                        subscription_id: "a".to_string(),
                        node_name: "US 01".to_string(),
                    },
                    block_on_missing: true,
                    fallback_node: None,
                },
                subscription_ids: vec!["a".to_string()],
                keyword_filter: Some("US".to_string()),
                excluded_nodes: vec![],
            },
        ];

        let browser_groups = vec![AppGroup {
            id: "browser_default".to_string(),
            name: "浏览器默认".to_string(),
            category: "browser".to_string(),
            icon: None,
            enabled: true,
            is_preset: false,
            target_id: None,
            rules: vec![
                RuleItem {
                    id: "br_r1".to_string(),
                    rule_type: RuleType::DomainSuffix,
                    pattern: "*.github.com".to_string(),
                    action: RuleAction::Proxy,
                    enabled: true,
                    target_id: None,
                    source: RuleSource::Manual,
                    note: None,
                },
                RuleItem {
                    id: "br_r2".to_string(),
                    rule_type: RuleType::DomainSuffix,
                    pattern: "openai.com".to_string(),
                    action: RuleAction::Proxy,
                    enabled: true,
                    target_id: Some("br_ai".to_string()),
                    source: RuleSource::Manual,
                    note: None,
                },
                RuleItem {
                    id: "br_r3".to_string(),
                    rule_type: RuleType::DomainExact,
                    pattern: "cn.github.com".to_string(),
                    action: RuleAction::Direct,
                    enabled: true,
                    target_id: None,
                    source: RuleSource::Manual,
                    note: None,
                },
            ],
        }];

        let opts = MihomoExtraOptions {
            browser_port: Some(17895),
            browser_listen: ListenPolicy::LoopbackOnly,
            browser_groups,
            ..Default::default()
        };

        let yaml_str = generate_mihomo_config_with_options(
            &pool,
            &channels,
            &[],
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-browser",
            &opts,
        )
        .expect("should generate browser port config");

        let parsed: serde_yaml::Value = serde_yaml::from_str(&yaml_str).unwrap();
        let listeners = parsed["listeners"].as_sequence().unwrap();
        assert_eq!(listeners.len(), 1);
        assert_eq!(listeners[0]["name"].as_str(), Some("browser_port"));
        assert_eq!(listeners[0]["port"].as_u64(), Some(17895));
        assert!(
            listeners[0].get("proxy").is_none(),
            "browser_port listener must route through rules, not hard-bind a single proxy"
        );

        let rules: Vec<&str> = parsed["rules"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(
            rules,
            vec![
                "AND,((IN-NAME,browser_port),(DOMAIN,cn.github.com)),DIRECT",
                "AND,((IN-NAME,browser_port),(DOMAIN-SUFFIX,github.com)),ch_br_daily",
                "AND,((IN-NAME,browser_port),(DOMAIN-SUFFIX,openai.com)),ch_br_ai",
                "IN-NAME,browser_port,DIRECT",
                "MATCH,ch_main_fast",
            ]
        );

        // Port collision check
        let collide_opts = MihomoExtraOptions {
            browser_port: Some(17890),
            ..Default::default()
        };
        let err = generate_mihomo_config_with_options(
            &pool,
            &channels,
            &[],
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-browser",
            &collide_opts,
        )
        .expect_err("browser port colliding with main port must fail");
        assert_eq!(err, ConfigGenError::DuplicatePort(17890));
    }

    #[test]
    fn test_config_gen_excludes_nodes_for_fastest_and_quota_first() {
        let pool = sample_pool();
        let channels = vec![
            StrategyChannel {
                id: "fast".to_string(),
                name: "Fast".to_string(),
                enabled: true,
                channel_kind: ChannelKind::MainPort,
                strategy: ChannelStrategy::Fastest {
                    tolerance_ms: 50,
                    interval_secs: 300,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![NodeRef {
                    subscription_id: "a".to_string(),
                    node_name: "HK 01".to_string(),
                }],
            },
            StrategyChannel {
                id: "quota".to_string(),
                name: "Quota".to_string(),
                enabled: true,
                channel_kind: ChannelKind::MainPort,
                strategy: ChannelStrategy::QuotaFirst {
                    min_remaining_gb: 10.0,
                    interval_secs: 300,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![NodeRef {
                    subscription_id: "b".to_string(),
                    node_name: "JP 01".to_string(),
                }],
            },
            StrategyChannel {
                id: "fixed".to_string(),
                name: "Fixed".to_string(),
                enabled: true,
                channel_kind: ChannelKind::MainPort,
                strategy: ChannelStrategy::Fixed {
                    node_ref: NodeRef {
                        subscription_id: "a".to_string(),
                        node_name: "HK 01".to_string(),
                    },
                    block_on_missing: true,
                    fallback_node: None,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![NodeRef {
                    subscription_id: "a".to_string(),
                    node_name: "HK 01".to_string(),
                }],
            },
        ];

        let yaml_str = generate_mihomo_config(
            &pool,
            &channels,
            &[],
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-excl",
        )
        .expect("should generate config with excluded nodes");
        let parsed: serde_yaml::Value = serde_yaml::from_str(&yaml_str).unwrap();
        let groups = parsed["proxy-groups"].as_sequence().unwrap();

        let proxies_of = |name: &str| -> Vec<String> {
            groups
                .iter()
                .find(|g| g["name"].as_str() == Some(name))
                .unwrap()["proxies"]
                .as_sequence()
                .unwrap()
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        };

        let fast_proxies = proxies_of("ch_fast");
        assert!(!fast_proxies.contains(&"sub_a::HK 01".to_string()));
        assert!(fast_proxies.contains(&"sub_a::US 01".to_string()));
        assert!(fast_proxies.contains(&"sub_b::JP 01".to_string()));

        let quota_proxies = proxies_of("ch_quota");
        assert!(!quota_proxies.contains(&"sub_b::JP 01".to_string()));
        assert!(quota_proxies.contains(&"sub_a::HK 01".to_string()));

        let fixed_proxies = proxies_of("ch_fixed");
        assert!(fixed_proxies.contains(&"sub_a::HK 01".to_string()));
        assert_eq!(fixed_proxies.first().map(String::as_str), Some("sub_a::HK 01"));
    }

    #[test]
    fn test_config_gen_fixed_strategy_places_locked_node_or_reject_first() {
        let pool = sample_pool();
        let channels = vec![
            StrategyChannel {
                id: "fixed_jp".to_string(),
                name: "Fixed JP".to_string(),
                enabled: true,
                channel_kind: ChannelKind::StandalonePort {
                    port: 17892,
                    listen_policy: None,
                },
                strategy: ChannelStrategy::Fixed {
                    node_ref: NodeRef {
                        subscription_id: "b".to_string(),
                        node_name: "JP 01".to_string(),
                    },
                    block_on_missing: true,
                    fallback_node: None,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
            StrategyChannel {
                id: "fixed_missing".to_string(),
                name: "Fixed Missing".to_string(),
                enabled: true,
                channel_kind: ChannelKind::MainPort,
                strategy: ChannelStrategy::Fixed {
                    node_ref: NodeRef {
                        subscription_id: "b".to_string(),
                        node_name: "NON_EXISTENT".to_string(),
                    },
                    block_on_missing: true,
                    fallback_node: None,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
        ];

        let yaml_str = generate_mihomo_config(
            &pool,
            &channels,
            &[],
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-fixed-first",
        )
        .expect("should generate config");
        let parsed: serde_yaml::Value = serde_yaml::from_str(&yaml_str).unwrap();
        let groups = parsed["proxy-groups"].as_sequence().unwrap();

        let first_of = |name: &str| -> Option<String> {
            groups
                .iter()
                .find(|g| g["name"].as_str() == Some(name))
                .and_then(|g| g["proxies"].as_sequence())
                .and_then(|seq| seq.first())
                .and_then(|v| v.as_str())
                .map(str::to_string)
        };

        assert_eq!(first_of("ch_fixed_jp").as_deref(), Some("sub_b::JP 01"));
        assert_eq!(first_of("ch_fixed_missing").as_deref(), Some("REJECT"));
    }

    #[test]
    fn test_config_gen_whitelist_fallback_direct_for_system_proxy_and_direct_mode() {
        let pool = sample_pool();
        let channels = vec![StrategyChannel {
            id: "fast".to_string(),
            name: "Fast".to_string(),
            enabled: true,
            channel_kind: ChannelKind::MainPort,
            strategy: ChannelStrategy::Fastest {
                tolerance_ms: 50,
                interval_secs: 300,
            },
            subscription_ids: vec![],
            keyword_filter: None,
            excluded_nodes: vec![],
        }];
        let groups = vec![AppGroup {
            id: "ai".to_string(),
            name: "AI".to_string(),
            category: "ai".to_string(),
            icon: None,
            enabled: true,
            is_preset: false,
            target_id: None,
            rules: vec![RuleItem {
                id: "r1".to_string(),
                rule_type: RuleType::DomainSuffix,
                pattern: "google.com".to_string(),
                action: RuleAction::Proxy,
                enabled: true,
                target_id: None,
                source: RuleSource::Manual,
                note: None,
            }],
        }];

        // SystemProxy + Whitelist -> whitelisted domain goes to proxy, unmatched falls back to DIRECT
        let whitelist_opts = MihomoExtraOptions {
            main_fallback_direct: true,
            force_direct_mode: false,
            ..Default::default()
        };
        let yaml_wl = generate_mihomo_config_with_options(
            &pool,
            &channels,
            &groups,
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-wl",
            &whitelist_opts,
        )
        .unwrap();
        let parsed_wl: serde_yaml::Value = serde_yaml::from_str(&yaml_wl).unwrap();
        let rules_wl: Vec<&str> = parsed_wl["rules"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(rules_wl, vec!["DOMAIN-SUFFIX,google.com,ch_fast", "MATCH,DIRECT"]);

        // Direct mode -> skips main proxy rules and matches DIRECT
        let direct_opts = MihomoExtraOptions {
            main_fallback_direct: true,
            force_direct_mode: true,
            ..Default::default()
        };
        let yaml_dir = generate_mihomo_config_with_options(
            &pool,
            &channels,
            &groups,
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-dir",
            &direct_opts,
        )
        .unwrap();
        let parsed_dir: serde_yaml::Value = serde_yaml::from_str(&yaml_dir).unwrap();
        let rules_dir: Vec<&str> = parsed_dir["rules"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(rules_dir, vec!["MATCH,DIRECT"]);
    }

    #[test]
    fn test_config_gen_emits_process_name_rules() {
        let pool = sample_pool();
        let channels = vec![StrategyChannel {
            id: "jp_fixed".to_string(),
            name: "JP Fixed".to_string(),
            enabled: true,
            channel_kind: ChannelKind::MainPort,
            strategy: ChannelStrategy::Fixed {
                node_ref: NodeRef {
                    subscription_id: "b".to_string(),
                    node_name: "JP 01".to_string(),
                },
                block_on_missing: true,
                fallback_node: None,
            },
            subscription_ids: vec![],
            keyword_filter: None,
            excluded_nodes: vec![],
        }];
        let groups = vec![AppGroup {
            id: "desktop_apps".to_string(),
            name: "桌面应用".to_string(),
            category: "apps".to_string(),
            icon: None,
            enabled: true,
            is_preset: false,
            target_id: Some("jp_fixed".to_string()),
            rules: vec![
                RuleItem {
                    id: "p1".to_string(),
                    rule_type: RuleType::ProcessName,
                    pattern: "agy".to_string(),
                    action: RuleAction::Proxy,
                    enabled: true,
                    target_id: None,
                    source: RuleSource::Manual,
                    note: None,
                },
                RuleItem {
                    id: "p2".to_string(),
                    rule_type: RuleType::ProcessName,
                    pattern: "WeChat".to_string(),
                    action: RuleAction::Direct,
                    enabled: true,
                    target_id: None,
                    source: RuleSource::Manual,
                    note: None,
                },
            ],
        }];
        let opts = MihomoExtraOptions {
            main_fallback_direct: true,
            ..Default::default()
        };
        let yaml = generate_mihomo_config_with_options(
            &pool,
            &channels,
            &groups,
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-proc",
            &opts,
        )
        .unwrap();
        let parsed: serde_yaml::Value = serde_yaml::from_str(&yaml).unwrap();
        let rules: Vec<&str> = parsed["rules"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(
            rules,
            vec![
                "PROCESS-NAME,WeChat,DIRECT",
                "PROCESS-NAME,agy,ch_jp_fixed",
                "MATCH,DIRECT",
            ]
        );
    }

    #[test]
    fn tun_mode_bypasses_adguard_network_extension_and_uses_doh() {
        let pool = sample_pool();
        let channels = vec![];
        let groups = vec![];
        let opts = MihomoExtraOptions {
            tun_enabled: true,
            tun_dns_hijack: false,
            main_fallback_direct: true,
            ..Default::default()
        };
        let yaml = generate_mihomo_config_with_options(
            &pool,
            &channels,
            &groups,
            17890,
            ListenPolicy::LoopbackOnly,
            19090,
            "secret-tun-adguard",
            &opts,
        )
        .unwrap();
        let parsed: serde_yaml::Value = serde_yaml::from_str(&yaml).unwrap();
        assert!(parsed["tun"]["dns-hijack"].is_null());
        let rules: Vec<&str> = parsed["rules"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(rules.contains(&"PROCESS-NAME,com.adguard.mac.adguard.network-extension,DIRECT"));
        assert!(rules.contains(&"PROCESS-NAME,AdGuard,DIRECT"));
    }
}
