use crate::model::{AppGroup, PresetBundle, PresetGroup, PresetOverlay, RuleSource};
use crate::storage::StorageResult;
use std::collections::HashSet;

pub const BUNDLED_PRESETS_JSON: &str = include_str!("../../resources/presets.json");

pub fn load_bundled_presets() -> StorageResult<PresetBundle> {
    let bundle: PresetBundle = serde_json::from_str(BUNDLED_PRESETS_JSON)?;
    Ok(bundle)
}

pub fn merge_presets_with_overlay(
    presets: &[PresetGroup],
    overlay: &PresetOverlay,
) -> Vec<AppGroup> {
    presets
        .iter()
        .map(|preset| {
            let group_overlay = overlay.groups.get(&preset.id);
            let enabled = group_overlay
                .and_then(|o| o.enabled)
                .unwrap_or(preset.default_enabled);
            let target_id = group_overlay.and_then(|o| o.target_id.clone());

            let disabled_ids: HashSet<&str> = group_overlay
                .map(|o| o.disabled_rule_ids.iter().map(String::as_str).collect())
                .unwrap_or_default();

            let mut seen_ids: HashSet<String> = HashSet::new();
            let mut rules = Vec::with_capacity(
                preset.rules.len() + group_overlay.map_or(0, |o| o.added_rules.len()),
            );

            for base_rule in &preset.rules {
                let mut rule = base_rule.clone();
                rule.source = RuleSource::Preset;
                if disabled_ids.contains(rule.id.as_str()) {
                    rule.enabled = false;
                }
                seen_ids.insert(rule.id.clone());
                rules.push(rule);
            }

            if let Some(o) = group_overlay {
                for added in &o.added_rules {
                    if seen_ids.insert(added.id.clone()) {
                        rules.push(added.clone());
                    }
                }
            }

            AppGroup {
                id: preset.id.clone(),
                name: preset.name.clone(),
                category: preset.category.clone(),
                icon: preset.icon.clone(),
                enabled,
                is_preset: true,
                target_id,
                rules,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{GroupOverlay, RuleAction, RuleItem, RuleSource, RuleType};

    #[test]
    fn test_preset_overlay_preserves_disabled_and_added_rules_across_preset_upgrade() {
        let base_v1 = vec![PresetGroup {
            id: "preset_github".to_string(),
            name: "GitHub".to_string(),
            category: "dev".to_string(),
            icon: Some("github".to_string()),
            default_enabled: true,
            rules: vec![
                RuleItem {
                    id: "gh_main".to_string(),
                    rule_type: RuleType::DomainSuffix,
                    pattern: "github.com".to_string(),
                    action: RuleAction::Proxy,
                    enabled: true,
                    target_id: None,
                    source: RuleSource::Preset,
                    note: None,
                },
                RuleItem {
                    id: "gh_assets".to_string(),
                    rule_type: RuleType::DomainSuffix,
                    pattern: "githubassets.com".to_string(),
                    action: RuleAction::Proxy,
                    enabled: true,
                    target_id: None,
                    source: RuleSource::Preset,
                    note: None,
                },
            ],
        }];

        let mut overlay = PresetOverlay::default();
        overlay.groups.insert(
            "preset_github".to_string(),
            GroupOverlay {
                enabled: Some(true),
                target_id: Some("ch_fast".to_string()),
                disabled_rule_ids: vec!["gh_assets".to_string()],
                added_rules: vec![RuleItem {
                    id: "disc_gh_copilot".to_string(),
                    rule_type: RuleType::DomainSuffix,
                    pattern: "githubcopilot.com".to_string(),
                    action: RuleAction::Proxy,
                    enabled: true,
                    target_id: None,
                    source: RuleSource::Discovery,
                    note: Some("discovered".to_string()),
                }],
            },
        );

        // Simulate preset upgrade: v2 adds a new base domain `raw.githubusercontent.com`
        let mut base_v2 = base_v1;
        base_v2[0].rules.push(RuleItem {
            id: "gh_raw".to_string(),
            rule_type: RuleType::DomainExact,
            pattern: "raw.githubusercontent.com".to_string(),
            action: RuleAction::Proxy,
            enabled: true,
            target_id: None,
            source: RuleSource::Preset,
            note: None,
        });

        let merged = merge_presets_with_overlay(&base_v2, &overlay);
        assert_eq!(merged.len(), 1);
        let group = &merged[0];
        assert_eq!(group.id, "preset_github");
        assert!(group.is_preset);
        assert!(group.enabled);
        assert_eq!(group.target_id.as_deref(), Some("ch_fast"));
        assert_eq!(group.rules.len(), 4);

        let assets = group.rules.iter().find(|r| r.id == "gh_assets").unwrap();
        assert!(!assets.enabled, "disabled preset rule must remain disabled");

        let new_base = group.rules.iter().find(|r| r.id == "gh_raw").unwrap();
        assert!(new_base.enabled, "newly added preset rule must be enabled");

        let added = group
            .rules
            .iter()
            .find(|r| r.id == "disc_gh_copilot")
            .unwrap();
        assert!(added.enabled);
        assert_eq!(added.source, RuleSource::Discovery);
    }

    #[test]
    fn test_bundled_presets_contain_core_apps() {
        let bundle = load_bundled_presets().expect("bundled presets must parse");
        let ids: Vec<&str> = bundle.groups.iter().map(|g| g.id.as_str()).collect();
        for expected in [
            "preset_github",
            "preset_cursor",
            "preset_openai",
            "preset_claude",
            "preset_google",
            "preset_discord",
            "preset_telegram",
            "preset_steam",
        ] {
            assert!(
                ids.contains(&expected),
                "missing bundled preset: {}",
                expected
            );
        }
        for group in &bundle.groups {
            assert!(
                !group.rules.is_empty(),
                "preset {} must have at least one rule",
                group.id
            );
        }
    }

    #[test]
    fn test_bundled_presets_at_least_100_and_google_full_coverage() {
        let bundle = load_bundled_presets().expect("bundled presets must parse");
        assert!(
            bundle.groups.len() >= 100,
            "expected at least 100 built-in presets, got {}",
            bundle.groups.len()
        );

        let mut seen_ids = HashSet::new();
        let mut default_enabled_ids = Vec::new();
        for group in &bundle.groups {
            assert!(
                seen_ids.insert(group.id.as_str()),
                "duplicate preset group id: {}",
                group.id
            );
            assert!(
                !group.category.trim().is_empty(),
                "preset {} must have a non-empty category",
                group.id
            );
            assert!(
                !group.rules.is_empty(),
                "preset {} must have at least one rule",
                group.id
            );
            if group.default_enabled {
                default_enabled_ids.push(group.id.as_str());
            }
        }

        // Only the core 8 presets are enabled by default to keep default PAC lean
        assert_eq!(default_enabled_ids.len(), 8);
        for core_id in [
            "preset_github",
            "preset_cursor",
            "preset_openai",
            "preset_claude",
            "preset_google",
            "preset_discord",
            "preset_telegram",
            "preset_steam",
        ] {
            assert!(
                default_enabled_ids.contains(&core_id),
                "core preset {} should be default_enabled",
                core_id
            );
        }

        // Verify Google full ecosystem coverage (Google, YouTube, Gemini, Antigravity, Firebase, Cloud)
        let google_group = bundle
            .groups
            .iter()
            .find(|g| g.id == "preset_google")
            .expect("preset_google must exist");
        let google_patterns: HashSet<&str> = google_group
            .rules
            .iter()
            .map(|r| r.pattern.as_str())
            .collect();
        for domain in [
            "google.com",
            "googleapis.com",
            "youtube.com",
            "youtu.be",
            "gemini.google.com",
            "aistudio.google.com",
            "antigravity.google",
            "deepmind.google",
            "firebase.google.com",
            "cloud.google.com",
        ] {
            assert!(
                google_patterns.contains(domain),
                "preset_google must cover {}",
                domain
            );
        }
    }
}
