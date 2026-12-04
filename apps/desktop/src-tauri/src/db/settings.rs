use super::books::get_book;
use super::models::SettingsPayload;
use super::time::now_millis;
use rusqlite::{params, Connection};
use serde_json::{Map, Value};

pub const SETTING_KEYS: [&str; 35] = [
    "reader.typography",
    "reader.mode",
    "reader.webSearch",
    "reader.externalAskTarget",
    "reader.resumeOnStart",
    "reader.androidDisplay",
    "reader.desktopDisplay",
    "reader.pageIndicators",
    "reader.speech",
    "reader.pdf",
    "txt.import",
    "ui.theme",
    "ui.home",
    "ui.layout",
    // 界面语言：system 跟随系统，其余为 BCP-47 标签
    "ui.locale",
    "library.view",
    "library.sort",
    "plugins.enabled",
    "plugins.slots",
    // 二期：AI、编译、检索顺序、翻译术语表、编译快照
    "ai.providers",
    "ai.budget",
    "ai.assistant",
    // 首次启动的 AI 引导是否已完成（跳过也算完成）
    "ai.onboarding",
    // 本机 Ollama 的启动偏好：开机随应用自动拉起、当前选用的模型
    "ai.local",
    // 本地语义检索：默认关闭，需用户显式同意后下载模型
    "ai.embedding",
    "compile.depth",
    "kb.snapshot",
    "lookup.order",
    "translate.glossary",
    "translate.target",
    // AI 生成内容（知识页/回答/题目）的输出语言，auto 表示跟随界面语言
    "content.outputLanguage",
    // 三期：学习闭环
    "learning.review",
    "learning.mastery",
    "learning.quiz",
    "learning.feynman",
];

const CUSTOM_CSS_LIMIT: usize = 32 * 1024;
const HOME_CONFIG_LIMIT: usize = 64 * 1024;
const PLUGIN_PREFERENCES_LIMIT: usize = 512;

fn number_in_range(value: &Value, min: f64, max: f64) -> bool {
    value.as_f64().map_or(false, |number| {
        number.is_finite() && number >= min && number <= max
    })
}

fn string_in(value: &Value, allowed: &[&str]) -> bool {
    value.as_str().map_or(false, |text| allowed.contains(&text))
}

/**
 * BCP-47 形状校验（2–3 位主语言 + 至多 3 段 1–8 位子标签）。
 * 语言清单由前端 language.ts 维护，这里不复制白名单，新增语种无需改 Rust。
 */
fn is_language_tag(text: &str) -> bool {
    let mut parts = text.split('-');
    let Some(primary) = parts.next() else {
        return false;
    };
    if !(2..=3).contains(&primary.len()) || !primary.chars().all(|c| c.is_ascii_alphabetic()) {
        return false;
    }
    let mut segments = 1;
    for part in parts {
        segments += 1;
        if segments > 4
            || part.is_empty()
            || part.len() > 8
            || !part.chars().all(|c| c.is_ascii_alphanumeric())
        {
            return false;
        }
    }
    true
}

fn validate_typography(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "排版设置必须是对象".to_string())?;
    if let Some(font_size) = record.get("fontSize") {
        if !number_in_range(font_size, 12.0, 40.0) {
            return Err("字号需要在 12–40 之间".to_string());
        }
    }
    if let Some(font) = record.get("font") {
        if !string_in(font, &["serif", "sans"]) {
            return Err("未知的字体".to_string());
        }
    }
    if let Some(line_height) = record.get("lineHeight") {
        if !number_in_range(line_height, 1.2, 2.6) {
            return Err("行距需要在 1.2–2.6 之间".to_string());
        }
    }
    if let Some(margin) = record.get("margin") {
        if !number_in_range(margin, 0.0, 96.0) {
            return Err("页边距需要在 0–96 之间".to_string());
        }
    }
    if let Some(letter_spacing) = record.get("letterSpacing") {
        if !number_in_range(letter_spacing, -0.05, 0.2) {
            return Err("字距需要在 -0.05–0.2 之间".to_string());
        }
    }
    if let Some(text_indent) = record.get("textIndent") {
        if !number_in_range(text_indent, 0.0, 4.0) {
            return Err("首行缩进需要在 0–4 之间".to_string());
        }
    }
    if let Some(align) = record.get("align") {
        if !string_in(align, &["justify", "start", "center"]) {
            return Err("未知的对齐方式".to_string());
        }
    }
    if let Some(theme) = record.get("theme") {
        // 内置主题名或插件主题 id，与前端 THEME_SETTING_PATTERN 同规则
        let ok = theme.as_str().is_some_and(|s| {
            !s.is_empty()
                && s.len() <= 64
                && s.split(['.', '-']).all(|part| {
                    !part.is_empty()
                        && part
                            .chars()
                            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
                })
        });
        if !ok {
            return Err("未知的主题".to_string());
        }
    }
    if let Some(columns) = record.get("columns") {
        if !matches!(columns.as_i64(), Some(1 | 2)) {
            return Err("分栏数只能是 1 或 2".to_string());
        }
    }
    if let Some(spread) = record.get("spread") {
        if spread.as_bool().is_none() {
            return Err("双页开关必须是布尔值".to_string());
        }
    }
    if let Some(page_turn) = record.get("pageTurn") {
        if !string_in(page_turn, &["none", "slide", "fade", "cover", "curl"]) {
            return Err("未知的翻页动画方案".to_string());
        }
    }
    if let Some(custom_css) = record.get("customCss") {
        let css = custom_css
            .as_str()
            .ok_or_else(|| "自定义 CSS 必须是文本".to_string())?;
        if css.len() > CUSTOM_CSS_LIMIT {
            return Err("自定义 CSS 不能超过 32KB".to_string());
        }
    }
    Ok(())
}

fn validate_txt_import(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "TXT 导入设置必须是对象".to_string())?;
    if let Some(encoding) = record.get("encoding") {
        if !string_in(
            encoding,
            &["auto", "utf-8", "utf-16le", "utf-16be", "gb18030", "big5"],
        ) {
            return Err("未知的文本编码".to_string());
        }
    }
    if let Some(split_rule) = record.get("splitRule") {
        if !string_in(split_rule, &["auto", "single", "formfeed"]) {
            return Err("未知的分章规则".to_string());
        }
    }
    Ok(())
}

fn validate_pdf(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "PDF 设置必须是对象".to_string())?;
    if let Some(zoom) = record.get("zoom") {
        if zoom.as_str() != Some("fit-width") && !number_in_range(zoom, 0.5, 3.0) {
            return Err("PDF 缩放需要在 0.5–3 之间或选择适宽".to_string());
        }
    }
    if let Some(spread) = record.get("spread") {
        if !string_in(spread, &["single", "double"]) {
            return Err("未知的翻页方式".to_string());
        }
    }
    Ok(())
}

fn validate_home(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "书房布局必须是对象".to_string())?;
    if record.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("不支持的书房布局版本".to_string());
    }
    let encoded =
        serde_json::to_string(value).map_err(|error| format!("序列化书房布局失败：{error}"))?;
    if encoded.len() > HOME_CONFIG_LIMIT {
        return Err("书房布局不能超过 64KB".to_string());
    }
    Ok(())
}

fn is_resource_segment(part: &str) -> bool {
    let mut chars = part.chars();
    match chars.next() {
        Some(c) if c.is_ascii_lowercase() || c.is_ascii_digit() => {}
        _ => return false,
    }
    let mut separator = false;
    for c in chars {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            separator = false;
        } else if c == '.' || c == '-' {
            if separator {
                return false;
            }
            separator = true;
        } else {
            return false;
        }
    }
    !separator
}

fn is_resource_key(key: &str) -> bool {
    let mut parts = key.split('/');
    let plugin = parts.next().unwrap_or("");
    let resource = parts.next().unwrap_or("");
    if parts.next().is_some() {
        return false;
    }
    is_resource_segment(plugin) && is_resource_segment(resource)
}

fn validate_plugins(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "插件设置必须是对象".to_string())?;
    if record.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("不支持的插件设置版本".to_string());
    }
    let enabled = record
        .get("enabled")
        .and_then(Value::as_object)
        .ok_or_else(|| "插件启停表必须是对象".to_string())?;
    if enabled.len() > PLUGIN_PREFERENCES_LIMIT {
        return Err("插件启停条目过多".to_string());
    }
    for (key, flag) in enabled {
        if !is_resource_key(key) {
            return Err(format!("插件资源键无效：{key}"));
        }
        if flag.as_bool().is_none() {
            return Err("插件启停状态必须是布尔值".to_string());
        }
    }
    Ok(())
}

const PROVIDER_ID_PATTERN: &str = "provider id";

fn validate_provider_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-' || ch == '.')
}

/** Provider 配置只存端点与模型；密钥必须进系统凭据库，落库一律拒绝。 */
fn validate_ai_providers(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| format!("{PROVIDER_ID_PATTERN} 配置必须是对象"))?;
    if record.len() > 16 {
        return Err("AI provider 数量过多".to_string());
    }
    for (id, config) in record {
        if !validate_provider_id(id) {
            return Err(format!("AI provider id 无效：{id}"));
        }
        let config = config
            .as_object()
            .ok_or_else(|| format!("AI provider {id} 配置必须是对象"))?;
        if config.contains_key("apiKey") || config.contains_key("api_key") {
            return Err("密钥不能写入设置，请使用系统凭据库".to_string());
        }
        if let Some(base_url) = config.get("baseUrl") {
            let url = base_url
                .as_str()
                .ok_or_else(|| "baseUrl 必须是字符串".to_string())?;
            let loopback =
                url.starts_with("http://localhost") || url.starts_with("http://127.0.0.1");
            if !(url.starts_with("https://") || loopback) {
                return Err("baseUrl 只允许 HTTPS 或本机地址".to_string());
            }
        }
        if let Some(no_key) = config.get("noKey") {
            if no_key.as_bool().is_none() {
                return Err("noKey 必须是布尔值".to_string());
            }
        }
        for field in ["model", "modelFast", "modelStrong"] {
            if let Some(model) = config.get(field) {
                if model.as_str().map_or(true, |text| text.len() > 128) {
                    return Err(format!("{field} 必须是字符串且不超过 128 字符"));
                }
            }
        }
    }
    Ok(())
}

fn validate_ai_budget(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "AI 调用上限必须是对象".to_string())?;
    if let Some(item) = record.get("dailyCalls") {
        if !number_in_range(item, 0.0, 100_000.0) {
            return Err("dailyCalls 需要在 0–100000 之间".to_string());
        }
    }
    Ok(())
}

fn validate_ai_assistant(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "助手设置必须是对象".to_string())?;
    if let Some(model) = record.get("model") {
        if model
            .as_str()
            .map_or(true, |text| text.is_empty() || text.len() > 128)
        {
            return Err("助手模型名无效".to_string());
        }
    }
    if let Some(steps) = record.get("maxSteps") {
        if !number_in_range(steps, 1.0, 32.0) {
            return Err("maxSteps 需要在 1–32 之间".to_string());
        }
    }
    if record
        .get("localOnly")
        .is_some_and(|value| !value.is_boolean())
    {
        return Err("本地模型限制必须是布尔值".to_string());
    }
    if let Some(value) = record.get("sources") {
        let cli_names = cli_names();
        let sources = value.as_object().ok_or("任务来源必须是对象")?;
        for (task, source) in sources {
            let source = source.as_str().ok_or("任务来源无效")?;
            let valid_provider = source.strip_prefix("provider:").is_some_and(|id| {
                !id.is_empty()
                    && id.len() <= 64
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
            });
            if !["qa", "translate", "summary"].contains(&task.as_str())
                || (!valid_provider
                    && !source
                        .strip_prefix("cli:")
                        .is_some_and(|id| cli_names.contains_key(id)))
            {
                return Err("任务来源无效".to_string());
            }
        }
    }
    if let Some(value) = record.get("cliPaths") {
        let paths = value.as_object().ok_or("CLI 路径必须是对象")?;
        for (name, path) in paths {
            if !cli_names().contains_key(name)
                || !path.as_str().is_some_and(|path| {
                    !path.is_empty() && path.len() <= 4096 && !path.contains('\0')
                })
            {
                return Err("CLI 路径无效".to_string());
            }
        }
    }
    Ok(())
}

pub(crate) fn cli_names() -> &'static serde_json::Map<String, Value> {
    static NAMES: std::sync::LazyLock<serde_json::Map<String, Value>> =
        std::sync::LazyLock::new(|| {
            serde_json::from_str(include_str!("../../../ai-cli-providers.json"))
                .expect("CLI provider registry")
        });
    &NAMES
}

/** 语义检索开关；隐式开启一律拒绝，只能由用户带同意版本显式打开。 */
fn validate_ai_embedding(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "语义检索设置必须是对象".to_string())?;
    let enabled = record
        .get("enabled")
        .map(|item| {
            item.as_bool()
                .ok_or_else(|| "enabled 必须是布尔值".to_string())
        })
        .transpose()?
        .unwrap_or(false);
    let consent = record
        .get("consent")
        .map(|item| {
            item.as_u64()
                .filter(|version| *version <= 16)
                .ok_or_else(|| "consent 必须是 0–16 的整数".to_string())
        })
        .transpose()?
        .unwrap_or(0);
    if enabled && consent == 0 {
        return Err("启用语义检索前必须先同意下载模型".to_string());
    }
    if let Some(model) = record.get("modelId") {
        if !model
            .as_str()
            .map_or(false, |text| !text.is_empty() && text.len() <= 64)
        {
            return Err("modelId 无效".to_string());
        }
    }
    Ok(())
}

fn validate_ai_local(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "本机模型设置必须是对象".to_string())?;
    if let Some(auto_start) = record.get("autoStart") {
        if !auto_start.is_boolean() {
            return Err("autoStart 必须是布尔值".to_string());
        }
    }
    if let Some(model) = record.get("model") {
        if !model
            .as_str()
            .map_or(false, |text| !text.is_empty() && text.len() <= 128)
        {
            return Err("本机模型名称无效".to_string());
        }
    }
    Ok(())
}

fn validate_lookup_order(value: &Value) -> Result<(), String> {
    let list = value
        .as_array()
        .ok_or_else(|| "查词顺序必须是数组".to_string())?;
    if list.len() > 32 {
        return Err("查词顺序条目过多".to_string());
    }
    for item in list {
        if !item
            .as_str()
            .map_or(false, |text| !text.is_empty() && text.len() <= 64)
        {
            return Err("查词顺序项必须是非空字符串".to_string());
        }
    }
    Ok(())
}

fn validate_glossary(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "术语表必须是对象".to_string())?;
    let entries = record
        .get("entries")
        .and_then(Value::as_array)
        .ok_or_else(|| "术语表条目必须是数组".to_string())?;
    if entries.len() > 5000 {
        return Err("术语表条目过多".to_string());
    }
    for entry in entries {
        let entry = entry
            .as_object()
            .ok_or_else(|| "术语条目必须是对象".to_string())?;
        for field in ["source", "target"] {
            if !entry
                .get(field)
                .and_then(Value::as_str)
                .map_or(false, |text| !text.is_empty() && text.len() <= 256)
            {
                return Err(format!("术语 {field} 必须是非空字符串"));
            }
        }
    }
    Ok(())
}

fn validate_plugin_slots(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "插件槽位配置必须是对象".to_string())?;
    if record.len() > 16 {
        return Err("插件槽位配置项过多".to_string());
    }
    let slots = [
        "import.provider",
        "reader.format",
        "reader.textFlow",
        "knowledge.processor",
        "action.lookup",
        "action.quiz",
        "action.ask",
        "export.target",
        "graph.layout",
        "review.scheduler",
    ];
    for (slot, selection) in record {
        if !slots.contains(&slot.as_str()) {
            return Err(format!("未知的插件槽位：{slot}"));
        }
        let selection = selection
            .as_object()
            .ok_or_else(|| format!("槽位 {slot} 的配置必须是对象"))?;
        for field in ["order", "disabled"] {
            let Some(items) = selection.get(field) else {
                continue;
            };
            let list = items
                .as_array()
                .ok_or_else(|| format!("槽位 {slot} 的 {field} 必须是数组"))?;
            if list.len() > 32 {
                return Err(format!("槽位 {slot} 的 {field} 条目过多"));
            }
            for item in list {
                if !item
                    .as_str()
                    .map_or(false, |text| !text.is_empty() && text.len() <= 128)
                {
                    return Err(format!("槽位 {slot} 的 {field} 项必须是非空字符串"));
                }
            }
        }
        if let Some(providers) = selection.get("parameters") {
            let providers = providers
                .as_object()
                .ok_or_else(|| format!("槽位 {slot} 的 parameters 必须是对象"))?;
            if providers.len() > 16 {
                return Err(format!("槽位 {slot} 的参数提供方过多"));
            }
            for (provider, values) in providers {
                if provider.is_empty() || provider.len() > 128 {
                    return Err(format!("槽位 {slot} 的参数提供方 id 非法"));
                }
                let values = values
                    .as_object()
                    .ok_or_else(|| format!("槽位 {slot} 的 {provider} 参数必须是对象"))?;
                if values.len() > 16 {
                    return Err(format!("槽位 {slot} 的 {provider} 参数过多"));
                }
                for (key, value) in values {
                    if key.is_empty() || key.len() > 64 {
                        return Err(format!("槽位 {slot} 的参数键非法"));
                    }
                    let ok = match value {
                        Value::Bool(_) => true,
                        Value::Number(number) => number.as_f64().map_or(false, f64::is_finite),
                        Value::String(text) => text.len() <= 256,
                        _ => false,
                    };
                    if !ok {
                        return Err(format!("槽位 {slot} 的 {provider}.{key} 参数值非法"));
                    }
                }
            }
        }
    }
    Ok(())
}

pub fn validate_setting(key: &str, value: &Value) -> Result<(), String> {
    if !SETTING_KEYS.contains(&key) {
        return Err(format!("不支持的设置项：{key}"));
    }
    match key {
        "reader.typography" => validate_typography(value),
        "reader.mode" => {
            if string_in(value, &["paginated", "scrolled"]) {
                Ok(())
            } else {
                Err("未知的阅读模式".to_string())
            }
        }
        "reader.pdf" => validate_pdf(value),
        "txt.import" => validate_txt_import(value),
        "ui.theme" => {
            if string_in(value, &["light", "dark"]) {
                Ok(())
            } else {
                Err("未知的主题".to_string())
            }
        }
        "ui.home" => validate_home(value),
        "ui.layout" => {
            if string_in(value, &["desktop", "phone"]) {
                Ok(())
            } else {
                Err("未知的界面布局".to_string())
            }
        }
        "plugins.enabled" => validate_plugins(value),
        "plugins.slots" => validate_plugin_slots(value),
        "ai.providers" => validate_ai_providers(value),
        "ai.budget" => validate_ai_budget(value),
        "ai.assistant" => validate_ai_assistant(value),
        "ai.onboarding" => {
            if value.is_boolean() {
                Ok(())
            } else {
                Err("AI 引导状态必须是布尔值".to_string())
            }
        }
        "ai.local" => validate_ai_local(value),
        "ai.embedding" => validate_ai_embedding(value),
        "compile.depth" => {
            if string_in(value, &["quick", "standard", "deep"]) {
                Ok(())
            } else {
                Err("未知的编译深度".to_string())
            }
        }
        "lookup.order" => validate_lookup_order(value),
        "reader.externalAskTarget"
            if string_in(value, &["system", "doubao", "qianwen", "chatgpt", "grok"]) =>
        {
            Ok(())
        }
        "reader.externalAskTarget" => Err("外部提问应用设置无效".to_string()),
        "reader.webSearch" => {
            if value.get("version").and_then(Value::as_u64) == Some(1)
                && value.to_string().len() <= 100 * 1024
                && value
                    .get("defaultProviderId")
                    .and_then(Value::as_str)
                    .is_some_and(|id| !id.is_empty() && id.len() <= 64)
            {
                Ok(())
            } else {
                Err("网页搜索设置格式不正确".to_string())
            }
        }
        "reader.resumeOnStart" if value.is_boolean() => Ok(()),
        "reader.resumeOnStart" => Err("启动续读设置必须是布尔值".to_string()),
        "reader.pageIndicators" => {
            if matches!(
                value.as_str(),
                Some("both" | "page" | "progress" | "hidden")
            ) {
                Ok(())
            } else {
                Err("阅读页码与进度设置无效".to_string())
            }
        }
        "reader.androidDisplay" | "reader.desktopDisplay" => {
            if value.get("immersive").is_some_and(Value::is_boolean)
                && value.get("brightness").is_some_and(|brightness| {
                    brightness.is_null() || number_in_range(brightness, 0.05, 1.0)
                })
                && value.get("swipeBrightness").is_none_or(Value::is_boolean)
            {
                Ok(())
            } else {
                Err("阅读显示设置格式不正确".to_string())
            }
        }
        "reader.speech" => {
            if value.get("voice").is_some_and(|voice| {
                voice.is_null()
                    || voice
                        .as_str()
                        .is_some_and(|id| !id.is_empty() && id.len() <= 256)
            }) && value
                .get("rate")
                .is_some_and(|rate| number_in_range(rate, 0.5, 2.0))
                && value
                    .get("minutes")
                    .and_then(Value::as_u64)
                    .is_some_and(|minutes| minutes <= 120)
                && value.get("multilingual").is_some_and(Value::is_boolean)
            {
                Ok(())
            } else {
                Err("朗读设置格式不正确".into())
            }
        }
        "translate.glossary" => validate_glossary(value),
        "translate.target" => {
            if value
                .as_str()
                .map_or(false, |text| !text.is_empty() && text.len() <= 16)
            {
                Ok(())
            } else {
                Err("目标语言必须是非空字符串".to_string())
            }
        }
        "content.outputLanguage" => {
            if value
                .as_str()
                .map_or(false, |text| text == "auto" || is_language_tag(text))
            {
                Ok(())
            } else {
                Err("输出语言必须是 auto 或 BCP-47 语言标签".to_string())
            }
        }
        "ui.locale" => {
            if value
                .as_str()
                .map_or(false, |text| text == "system" || is_language_tag(text))
            {
                Ok(())
            } else {
                Err("界面语言必须是 system 或 BCP-47 语言标签".to_string())
            }
        }
        "library.view" => {
            if string_in(value, &["grid", "list"]) {
                Ok(())
            } else {
                Err("未知的书库视图".to_string())
            }
        }
        "library.sort" => {
            if string_in(value, &["recent", "added", "title", "progress"]) {
                Ok(())
            } else {
                Err("未知的排序方式".to_string())
            }
        }
        "kb.snapshot" => validate_compile_snapshot(value),
        "learning.review" => validate_learning_review(value),
        "learning.mastery" => validate_learning_mastery(value),
        "learning.quiz" => validate_learning_quiz(value),
        "learning.feynman" => validate_learning_feynman(value),
        _ => Err(format!("不支持的设置项：{key}")),
    }
}

fn validate_compile_snapshot(value: &Value) -> Result<(), String> {
    let object = value
        .as_object()
        .ok_or_else(|| "编译快照必须是对象".to_string())?;
    if object.get("version").and_then(Value::as_i64) != Some(1) {
        return Err("编译快照版本不支持".to_string());
    }
    if !object.get("savedAt").map_or(false, |item| item.is_i64()) {
        return Err("编译快照缺少 savedAt".to_string());
    }
    let chapters = object
        .get("chapters")
        .and_then(Value::as_object)
        .ok_or_else(|| "编译快照缺少章节表".to_string())?;
    if chapters.len() > 10_000 {
        return Err("编译快照章节过多".to_string());
    }
    for (id, hash) in chapters {
        if id.is_empty() || id.len() > 256 {
            return Err("编译快照章节 id 非法".to_string());
        }
        if !hash
            .as_str()
            .map_or(false, |text| !text.is_empty() && text.len() <= 256)
        {
            return Err("编译快照章节指纹非法".to_string());
        }
    }
    let order = object
        .get("order")
        .and_then(Value::as_array)
        .ok_or_else(|| "编译快照缺少章节顺序".to_string())?;
    if order.len() != chapters.len() {
        return Err("编译快照章节顺序与章节表长度不一致".to_string());
    }
    for item in order {
        if !item
            .as_str()
            .map_or(false, |text| chapters.contains_key(text))
        {
            return Err("编译快照章节顺序引用了不存在的章节".to_string());
        }
    }
    Ok(())
}

/** 设置校验只挡明显非法值；缺省字段由调用方补默认。 */
fn optional_number(
    object: &serde_json::Map<String, Value>,
    field: &str,
    min: f64,
    max: f64,
) -> Result<(), String> {
    match object.get(field) {
        None => Ok(()),
        Some(value) => {
            if number_in_range(value, min, max) {
                Ok(())
            } else {
                Err(format!("{field} 超出范围"))
            }
        }
    }
}

fn validate_learning_review(value: &Value) -> Result<(), String> {
    let object = value
        .as_object()
        .ok_or_else(|| "复习设置必须是对象".to_string())?;
    match object.get("dailyCap") {
        None => {}
        Some(item) => {
            let cap = item
                .as_i64()
                .ok_or_else(|| "每日上限必须是整数".to_string())?;
            if !(1..=50).contains(&cap) {
                return Err("每日上限必须在 1–50 之间".to_string());
            }
        }
    }
    match object.get("paused") {
        None => {}
        Some(item) if item.is_boolean() => {}
        Some(_) => return Err("paused 必须是布尔值".to_string()),
    }
    match object.get("reminder") {
        None => {}
        Some(item) if string_in(item, &["none", "daily", "weekly"]) => {}
        Some(_) => return Err("未知的复习提醒方式".to_string()),
    }
    Ok(())
}

fn validate_learning_mastery(value: &Value) -> Result<(), String> {
    let object = value
        .as_object()
        .ok_or_else(|| "掌握度设置必须是对象".to_string())?;
    match object.get("modelVersion") {
        None => {}
        Some(item) => {
            let version = item
                .as_i64()
                .ok_or_else(|| "掌握度模型版本必须是整数".to_string())?;
            if !(1..=100).contains(&version) {
                return Err("掌握度模型版本超出范围".to_string());
            }
        }
    }
    optional_number(object, "halfLifeDays", 1.0, 3650.0)
}

fn validate_learning_quiz(value: &Value) -> Result<(), String> {
    let object = value
        .as_object()
        .ok_or_else(|| "出题设置必须是对象".to_string())?;
    match object.get("difficulty") {
        None => {}
        Some(item) if string_in(item, &["easy", "standard", "hard"]) => {}
        Some(_) => return Err("未知的出题难度".to_string()),
    }
    match object.get("count") {
        None => {}
        Some(item) => {
            let count = item
                .as_i64()
                .ok_or_else(|| "出题数量必须是整数".to_string())?;
            if !(1..=20).contains(&count) {
                return Err("出题数量必须在 1–20 之间".to_string());
            }
        }
    }
    optional_number(object, "cacheTtlDays", 0.0, 3650.0)
}

fn validate_learning_feynman(value: &Value) -> Result<(), String> {
    let object = value
        .as_object()
        .ok_or_else(|| "费曼设置必须是对象".to_string())?;
    match object.get("strictness") {
        None => {}
        Some(item) if string_in(item, &["gentle", "standard", "strict"]) => {}
        Some(_) => return Err("未知的评分严格度".to_string()),
    }
    Ok(())
}

fn normalize_scope(scope: &str) -> Result<&str, String> {
    let scope = scope.trim();
    if scope.is_empty() {
        return Err("设置作用域不能为空".to_string());
    }
    Ok(scope)
}

fn load_scope(conn: &Connection, scope: &str) -> Result<Map<String, Value>, String> {
    let mut statement = conn
        .prepare("SELECT key, value FROM settings WHERE scope = ?1")
        .map_err(|error| format!("准备设置查询失败：{error}"))?;
    let mut rows = statement
        .query(params![scope])
        .map_err(|error| format!("查询设置失败：{error}"))?;
    let mut map = Map::new();
    while let Some(row) = rows
        .next()
        .map_err(|error| format!("读取设置失败：{error}"))?
    {
        let key: String = row
            .get(0)
            .map_err(|error| format!("读取设置键失败：{error}"))?;
        let raw: String = row
            .get(1)
            .map_err(|error| format!("读取设置值失败：{error}"))?;
        if !SETTING_KEYS.contains(&key.as_str()) {
            continue;
        }
        if let Ok(value) = serde_json::from_str::<Value>(&raw) {
            map.insert(key, value);
        }
    }
    Ok(map)
}

pub fn get_settings(conn: &Connection, book_id: Option<&str>) -> Result<SettingsPayload, String> {
    let global = load_scope(conn, "global")?;
    let book = match book_id {
        Some(id) if !id.trim().is_empty() => load_scope(conn, id.trim())?,
        _ => Map::new(),
    };
    Ok(SettingsPayload { global, book })
}

pub fn set_setting(conn: &Connection, key: &str, scope: &str, value: &Value) -> Result<(), String> {
    validate_setting(key, value)?;
    let scope = normalize_scope(scope)?;
    if scope != "global" && get_book(conn, scope)?.is_none() {
        return Err("书籍不存在".to_string());
    }
    let encoded =
        serde_json::to_string(value).map_err(|error| format!("序列化设置失败：{error}"))?;
    conn.execute(
        "INSERT INTO settings (key, scope, value, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(key, scope) DO UPDATE SET
            value = excluded.value,
            updated_at = excluded.updated_at",
        params![key, scope, encoded, now_millis()],
    )
    .map_err(|error| format!("保存设置失败：{error}"))?;
    Ok(())
}

pub fn delete_setting(conn: &Connection, key: &str, scope: &str) -> Result<(), String> {
    if !SETTING_KEYS.contains(&key) {
        return Err(format!("不支持的设置项：{key}"));
    }
    let scope = normalize_scope(scope)?;
    conn.execute(
        "DELETE FROM settings WHERE key = ?1 AND scope = ?2",
        params![key, scope],
    )
    .map_err(|error| format!("删除设置失败：{error}"))?;
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderSettingsOverride {
    typography: Value,
    mode: Value,
    text_flow_id: String,
}

pub fn set_reader_settings_scope(
    conn: &mut Connection,
    book_id: &str,
    overrides: Option<ReaderSettingsOverride>,
) -> Result<SettingsPayload, String> {
    let book_id = normalize_scope(book_id)?;
    if book_id == "global" {
        return Err("需要指定书籍".into());
    }
    let transaction = conn.transaction().map_err(|error| error.to_string())?;
    if get_book(&transaction, book_id)?.is_none() {
        return Err("书籍不存在".into());
    }

    let stored = load_scope(&transaction, book_id)?;
    let mut slots = stored
        .get("plugins.slots")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let previous = slots.clone();
    if let Some(overrides) = overrides {
        set_setting(
            &transaction,
            "reader.typography",
            book_id,
            &overrides.typography,
        )?;
        set_setting(&transaction, "reader.mode", book_id, &overrides.mode)?;
        slots.insert(
            "reader.textFlow".into(),
            serde_json::json!({ "order": [overrides.text_flow_id] }),
        );
    } else {
        delete_setting(&transaction, "reader.typography", book_id)?;
        delete_setting(&transaction, "reader.mode", book_id)?;
        slots.remove("reader.textFlow");
    }
    if slots.is_empty() {
        delete_setting(&transaction, "plugins.slots", book_id)?;
    } else if slots != previous {
        set_setting(
            &transaction,
            "plugins.slots",
            book_id,
            &Value::Object(slots),
        )?;
    }

    let snapshot = get_settings(&transaction, Some(book_id))?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(snapshot)
}

#[cfg(test)]
#[path = "tests/settings.rs"]
mod tests;
