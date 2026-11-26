use serde::Serialize;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Serialize)]
struct Voice {
    id: String,
    language: String,
    name: String,
    network: bool,
}

struct Active {
    child: Child,
    session: String,
}

#[derive(Default)]
struct SpeechState {
    active: Option<Active>,
    cancelled: VecDeque<String>,
    voices: Option<Vec<Voice>>,
    last_voice: Option<String>,
}

#[derive(Default)]
pub(crate) struct DesktopSpeech(Mutex<SpeechState>);

fn status(value: &str) -> Value {
    json!({ "status": value })
}

impl DesktopSpeech {
    pub(crate) fn list(&self) -> Value {
        let Some(voices) = system_voices() else {
            return status("engine_unavailable");
        };
        if let Ok(mut state) = self.0.lock() {
            state.voices = Some(voices.clone());
        }
        json!({ "status": "ok", "voices": voices })
    }

    pub(crate) fn speak(
        &self,
        session: &str,
        text: &str,
        language: Option<&str>,
        preferred: Option<&str>,
        rate: f64,
    ) -> Value {
        let need_voices = self
            .0
            .lock()
            .map(|state| state.voices.is_none())
            .unwrap_or(false);
        if need_voices && self.list()["status"] != "ok" {
            return status("engine_unavailable");
        }
        {
            let Ok(mut state) = self.0.lock() else {
                return status("speech_failed");
            };
            if state.cancelled.iter().any(|id| id == session) {
                return status("interrupted");
            }
            if state.active.is_some() {
                return status("busy");
            }
            let voice = choose_voice(
                state.voices.as_deref().unwrap_or_default(),
                language,
                preferred,
                state.last_voice.as_deref(),
            )
            .cloned();
            if voice.is_none() && preferred.is_some() {
                return status("voice_unavailable");
            }
            let Ok(child) = start_speech(text, voice.as_ref(), rate) else {
                return status("speech_failed");
            };
            state.last_voice = voice.map(|voice| voice.id);
            state.active = Some(Active {
                child,
                session: session.into(),
            });
        }

        let deadline = Instant::now() + Duration::from_secs(180);
        loop {
            {
                let Ok(mut state) = self.0.lock() else {
                    return status("speech_failed");
                };
                let cancelled = state.cancelled.iter().any(|id| id == session);
                let Some(active) = state
                    .active
                    .as_mut()
                    .filter(|active| active.session == session)
                else {
                    return status("interrupted");
                };
                match active.child.try_wait() {
                    Ok(Some(result)) => {
                        state.active = None;
                        return status(if cancelled {
                            "interrupted"
                        } else if result.success() {
                            "completed"
                        } else {
                            "speech_failed"
                        });
                    }
                    Ok(None) if Instant::now() < deadline => {}
                    _ => {
                        kill_active(&mut state);
                        return status("speech_failed");
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    pub(crate) fn stop(&self, session: &str) {
        if let Ok(mut state) = self.0.lock() {
            if !state.cancelled.iter().any(|id| id == session) {
                if state.cancelled.len() >= 32 {
                    state.cancelled.pop_front();
                }
                state.cancelled.push_back(session.into());
            }
            if state
                .active
                .as_ref()
                .is_some_and(|active| active.session == session)
            {
                kill_active(&mut state);
            }
        }
    }

    pub(crate) fn stop_all(&self) {
        if let Ok(mut state) = self.0.lock() {
            kill_active(&mut state);
        }
    }
}

impl Drop for DesktopSpeech {
    fn drop(&mut self) {
        if let Ok(state) = self.0.get_mut() {
            kill_active(state);
        }
    }
}

fn kill_active(state: &mut SpeechState) {
    if let Some(mut pending) = state.active.take() {
        let _ = pending.child.kill();
        let _ = pending.child.wait();
    }
}

fn choose_voice<'a>(
    voices: &'a [Voice],
    language: Option<&str>,
    preferred: Option<&str>,
    last: Option<&str>,
) -> Option<&'a Voice> {
    let selected = preferred.and_then(|id| voices.iter().find(|voice| voice.id == id));
    let last = last.and_then(|id| voices.iter().find(|voice| voice.id == id));
    if let Some(tag) = language {
        let base = tag.split('-').next()?;
        let matches = |voice: &Voice| voice.language.split('-').next() == Some(base);
        if let Some(voice) = selected.filter(|voice| matches(voice)) {
            return Some(voice);
        }
        let locale = match tag {
            "zh-Hant" => "zh-TW",
            "zh-Hans" => "zh-CN",
            _ => tag,
        };
        if let Some(voice) = voices
            .iter()
            .find(|voice| voice.language.eq_ignore_ascii_case(locale))
        {
            return Some(voice);
        }
        if let Some(voice) = voices.iter().find(|voice| matches(voice)) {
            return Some(voice);
        }
    }
    selected.or(last)
}

fn process_output(command: &mut Command) -> Option<String> {
    let output = command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

fn start_with_input(mut program: Command, payload: &[u8]) -> std::io::Result<Child> {
    let mut child = program
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let result = child
        .stdin
        .take()
        .ok_or_else(|| std::io::Error::other("Speech input is unavailable"))
        .and_then(|mut stdin| stdin.write_all(payload));
    if let Err(error) = result {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    Ok(child)
}

#[cfg(target_os = "macos")]
fn system_voices() -> Option<Vec<Voice>> {
    let rows = process_output(Command::new("/usr/bin/say").args(["-v", "?"]))?;
    Some(
        rows.lines()
            .filter_map(|row| {
                let (fields, _) = row.split_once('#')?;
                let (name, language) = fields.trim_end().rsplit_once(char::is_whitespace)?;
                let name = name.trim();
                if name.is_empty() || language.is_empty() {
                    return None;
                }
                Some(Voice {
                    id: name.into(),
                    name: name.into(),
                    language: language.replace('_', "-"),
                    network: false,
                })
            })
            .collect(),
    )
}

#[cfg(target_os = "macos")]
fn start_speech(text: &str, voice: Option<&Voice>, rate: f64) -> std::io::Result<Child> {
    let mut say = Command::new("/usr/bin/say");
    if let Some(voice) = voice {
        say.args(["-v", &voice.id]);
    }
    say.args(["-r", &(180.0 * rate).round().to_string(), "-f", "-"]);
    start_with_input(say, text.as_bytes())
}

#[cfg(target_os = "linux")]
fn espeak() -> Option<&'static str> {
    ["espeak-ng", "espeak"]
        .into_iter()
        .find(|binary| process_output(Command::new(binary).arg("--version")).is_some())
}

#[cfg(target_os = "linux")]
fn system_voices() -> Option<Vec<Voice>> {
    let rows = process_output(Command::new(espeak()?).arg("--voices"))?;
    let mut included = std::collections::HashSet::new();
    Some(
        rows.lines()
            .skip(1)
            .filter_map(|row| {
                let mut fields = row.split_whitespace();
                let language = fields.nth(1)?;
                let name = fields.nth(1)?;
                if !included.insert(language) {
                    return None;
                }
                Some(Voice {
                    id: language.into(),
                    name: name.replace('_', " "),
                    language: language.replace('_', "-"),
                    network: false,
                })
            })
            .collect(),
    )
}

#[cfg(target_os = "linux")]
fn start_speech(text: &str, voice: Option<&Voice>, rate: f64) -> std::io::Result<Child> {
    let binary = espeak().ok_or_else(|| std::io::Error::other("eSpeak is not installed"))?;
    let mut process = Command::new(binary);
    if let Some(voice) = voice {
        process.args(["-v", &voice.id]);
    }
    process.args(["-s", &(175.0 * rate).round().to_string(), "--stdin"]);
    start_with_input(process, text.as_bytes())
}

#[cfg(target_os = "windows")]
fn windows_speech(script: &str) -> Command {
    use base64::Engine;
    use std::os::windows::process::CommandExt;
    const PREFIX: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$tts = [System.Speech.Synthesis.SpeechSynthesizer]::new()
"#;
    let source = format!("{PREFIX}\n{script}");
    let bytes = source
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect::<Vec<_>>();
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    let mut process = Command::new("powershell.exe");
    process.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        &encoded,
    ]);
    process.creation_flags(0x0800_0000);
    process
}

#[cfg(target_os = "windows")]
fn system_voices() -> Option<Vec<Voice>> {
    const LIST: &str = r#"
$result = @($tts.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object {
    @{ id = $_.VoiceInfo.Name; name = $_.VoiceInfo.Name; language = $_.VoiceInfo.Culture.Name; network = $false }
})
ConvertTo-Json -InputObject $result -Compress
$tts.Dispose()
"#;
    #[derive(serde::Deserialize)]
    struct Installed {
        id: String,
        name: String,
        language: String,
        network: bool,
    }
    let text = process_output(&mut windows_speech(LIST))?;
    serde_json::from_str::<Vec<Installed>>(text.trim().trim_start_matches('\u{feff}'))
        .ok()
        .map(|rows| {
            rows.into_iter()
                .map(|row| Voice {
                    id: row.id,
                    name: row.name,
                    language: row.language,
                    network: row.network,
                })
                .collect()
        })
}

#[cfg(target_os = "windows")]
fn start_speech(text: &str, voice: Option<&Voice>, rate: f64) -> std::io::Result<Child> {
    const SPEAK: &str = r#"
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($inputData.voice) { $tts.SelectVoice([string]$inputData.voice) }
$tts.Rate = [int]$inputData.rate
$tts.Speak([string]$inputData.text)
$tts.Dispose()
"#;
    let rate = ((rate - 1.0) * if rate < 1.0 { 20.0 } else { 10.0 }).round() as i32;
    let payload = json!({ "voice": voice.map(|voice| &voice.id), "rate": rate, "text": text });
    start_with_input(windows_speech(SPEAK), payload.to_string().as_bytes())
}

#[cfg(target_os = "macos")]
pub(crate) fn open_voice_settings() -> Result<(), String> {
    Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.preference.universalaccess?SpokenContent")
        .spawn()
        .map(|_| ())
        .map_err(|_| "unavailable".into())
}

#[cfg(target_os = "windows")]
pub(crate) fn open_voice_settings() -> Result<(), String> {
    Command::new("explorer.exe")
        .arg("ms-settings:speech")
        .spawn()
        .map(|_| ())
        .map_err(|_| "unavailable".into())
}

#[cfg(target_os = "linux")]
pub(crate) fn open_voice_settings() -> Result<(), String> {
    Err("unavailable".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voices_follow_specific_regions_and_fall_back_to_the_selected_voice() {
        let voices: Vec<Voice> = ["en-US", "zh-CN", "zh-TW"]
            .into_iter()
            .map(|tag| Voice {
                id: tag.into(),
                language: tag.into(),
                name: tag.into(),
                network: false,
            })
            .collect();
        assert_eq!(
            choose_voice(&voices, Some("zh-Hant"), Some("en-US"), None)
                .unwrap()
                .id,
            "zh-TW"
        );
        assert_eq!(
            choose_voice(&voices, Some("fr"), Some("en-US"), None)
                .unwrap()
                .id,
            "en-US"
        );
        assert!(choose_voice(&voices, None, None, None).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires macOS system audio and an installed English voice"]
    fn macos_speaks_and_can_interrupt_an_active_utterance() {
        let speech = DesktopSpeech::default();
        assert_eq!(speech.list()["status"], "ok");
        let english = {
            let state = speech.0.lock().unwrap();
            let voices = state.voices.as_deref().unwrap();
            choose_voice(voices, Some("en-US"), None, None)
                .expect("install a system English voice before running this test")
                .id
                .clone()
        };
        assert_eq!(
            speech.speak("finish", "Glossa.", None, Some(&english), 2.0)["status"],
            "completed"
        );
        std::thread::scope(|scope| {
            let text = "Reading an example aloud. ".repeat(35);
            let worker = &speech;
            let playing =
                scope.spawn(move || worker.speak("cancel", &text, None, Some(&english), 1.0));
            let deadline = Instant::now() + Duration::from_secs(5);
            while speech.0.lock().unwrap().active.is_none() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(25));
            }
            assert!(speech.0.lock().unwrap().active.is_some());
            speech.stop("cancel");
            assert_eq!(playing.join().unwrap()["status"], "interrupted");
        });
        assert!(speech.0.lock().unwrap().active.is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires installed English, Japanese, Arabic and Korean system voices"]
    fn macos_speaks_a_multilingual_sample_with_installed_voices() {
        let speech = DesktopSpeech::default();
        assert_eq!(speech.list()["status"], "ok");
        let samples = [
            ("en-US", "This is English speech."),
            ("ja-JP", "これは日本語の読み上げです。"),
            ("ar-SA", "هذه تجربة للقراءة باللغة العربية."),
            ("ko-KR", "한국어 낭독을 확인합니다."),
        ];
        for (language, text) in samples {
            assert_eq!(
                speech.speak("voice-switch", text, Some(language), None, 1.0)["status"],
                "completed",
                "{language}"
            );
            let state = speech.0.lock().unwrap();
            let id = state
                .last_voice
                .as_deref()
                .expect("system voice not selected");
            let voice = state
                .voices
                .as_deref()
                .unwrap()
                .iter()
                .find(|voice| voice.id == id)
                .expect("selected voice not present in the system inventory");
            assert_eq!(
                voice.language.split('-').next(),
                language.split('-').next(),
                "{language} should use a voice for its own language"
            );
            println!("{language}: {} ({})", voice.name, voice.language);
        }
    }
}
