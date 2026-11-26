use super::time::{now_millis, now_nanos};
use super::SCHEMA_VERSION;
use rusqlite::{params, Connection, OptionalExtension};
use std::fs;
use std::path::Path;
use std::time::Duration;

pub fn open(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|error| format!("打开数据库失败：{error}"))?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|error| format!("设置数据库等待超时失败：{error}"))?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|error| format!("启用 WAL 失败：{error}"))?;
    conn.pragma_update(None, "synchronous", "NORMAL")
        .map_err(|error| format!("设置同步模式失败：{error}"))?;
    conn.pragma_update(None, "foreign_keys", "ON")
        .map_err(|error| format!("启用外键失败：{error}"))?;

    if let Some(current) = stored_schema_version(&conn)? {
        if current > SCHEMA_VERSION {
            return Err(format!(
                "数据库版本 {current} 高于当前应用支持的 {SCHEMA_VERSION}，请升级应用后再打开"
            ));
        }
        if current > 0 && current < SCHEMA_VERSION {
            snapshot_before_migrate(&conn, path, current)?;
        }
    }

    migrate(&conn)?;
    Ok(conn)
}

/// 返回 null 表示还没有 schema_migrations 表。
fn stored_schema_version(conn: &Connection) -> Result<Option<i64>, String> {
    let table: Option<String> = conn
        .query_row(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("检查迁移表失败：{error}"))?;
    if table.is_none() {
        return Ok(None);
    }
    conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |row| row.get(0),
    )
    .map(Some)
    .map_err(|error| format!("读取迁移版本失败：{error}"))
}

/// 只读当前库的迁移版本，不触发迁移；没有迁移表时视为 0。
pub fn schema_version(conn: &Connection) -> Result<i64, String> {
    Ok(stored_schema_version(conn)?.unwrap_or(0))
}

fn snapshot_before_migrate(conn: &Connection, path: &Path, version: i64) -> Result<(), String> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let staging = parent.join("staging");
    fs::create_dir_all(&staging).map_err(|error| format!("创建迁移快照目录失败：{error}"))?;
    let target = staging.join(format!("migrate-v{version}-{}.db", now_nanos()));
    conn.execute(
        "VACUUM INTO ?1",
        params![target.to_string_lossy().to_string()],
    )
    .map_err(|error| format!("创建迁移快照失败：{error}"))?;
    Ok(())
}

/// 单连接上的事务封装；闭包返回 Err 时自动回滚。
pub fn with_transaction<T, F>(conn: &Connection, f: F) -> Result<T, String>
where
    F: FnOnce(&Connection) -> Result<T, String>,
{
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启事务失败：{error}"))?;
    let value = f(&transaction)?;
    transaction
        .commit()
        .map_err(|error| format!("提交事务失败：{error}"))?;
    Ok(value)
}

/// 迁移按版本升序排列；整条链共用一个事务。
struct Migration {
    version: i64,
    context: &'static str,
    sql: &'static str,
}

const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        context: "执行迁移失败",
        sql: "CREATE TABLE books (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                author TEXT,
                language TEXT,
                format TEXT NOT NULL CHECK (format IN ('epub', 'pdf', 'txt')),
                file_hash TEXT NOT NULL UNIQUE,
                file_name TEXT NOT NULL,
                cover_name TEXT,
                created_at INTEGER NOT NULL,
                last_opened_at INTEGER
            );
            CREATE TABLE reading_progress (
                book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
                cfi TEXT,
                fraction REAL NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_books_last_opened ON books(last_opened_at DESC);",
    },
    Migration {
        version: 2,
        context: "执行书签迁移失败",
        sql: "CREATE TABLE bookmarks (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                cfi TEXT NOT NULL,
                fraction REAL NOT NULL DEFAULT 0,
                chapter TEXT,
                label TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX idx_bookmarks_book ON bookmarks(book_id, fraction);",
    },
    Migration {
        version: 3,
        context: "执行标注迁移失败",
        sql: "CREATE TABLE annotations (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                cfi TEXT NOT NULL,
                section INTEGER NOT NULL DEFAULT 0,
                fraction REAL NOT NULL DEFAULT 0,
                chapter TEXT,
                quote TEXT NOT NULL,
                quote_prefix TEXT,
                quote_suffix TEXT,
                kind TEXT NOT NULL DEFAULT 'highlight' CHECK (kind IN ('highlight', 'excerpt')),
                style TEXT NOT NULL DEFAULT 'highlight' CHECK (style IN ('highlight', 'underline', 'squiggly')),
                color TEXT NOT NULL DEFAULT 'yellow' CHECK (color IN ('yellow', 'green', 'blue', 'pink', 'purple')),
                note TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_annotations_book ON annotations(book_id, section, fraction);",
    },
    Migration {
        version: 4,
        context: "执行标注锚点迁移失败",
        sql: "ALTER TABLE annotations ADD COLUMN anchor TEXT;
            ALTER TABLE annotations ADD COLUMN anchor_kind TEXT;",
    },
    Migration {
        version: 5,
        context: "执行设置表迁移失败",
        sql: "CREATE TABLE settings (
                key TEXT NOT NULL,
                scope TEXT NOT NULL,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (key, scope)
            );
            CREATE INDEX idx_settings_scope ON settings(scope);",
    },
    Migration {
        version: 6,
        context: "执行词典迁移失败",
        sql: "CREATE TABLE dictionaries (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                source TEXT NOT NULL,
                lang TEXT NOT NULL,
                entry_count INTEGER NOT NULL DEFAULT 0,
                priority INTEGER NOT NULL DEFAULT 0,
                builtin INTEGER NOT NULL DEFAULT 0,
                path TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE lookup_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                term TEXT NOT NULL,
                book_id TEXT,
                dict_id TEXT,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX idx_lookup_history_time ON lookup_history(created_at DESC);",
    },
    Migration {
        version: 10,
        context: "执行章节文本迁移失败",
        sql: "CREATE TABLE chapters (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                idx INTEGER NOT NULL,
                label TEXT,
                href TEXT,
                char_start INTEGER NOT NULL DEFAULT 0,
                char_count INTEGER NOT NULL DEFAULT 0,
                hidden_flow INTEGER NOT NULL DEFAULT 0,
                extract_version INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE (book_id, idx)
            );
            CREATE INDEX idx_chapters_book ON chapters(book_id, idx);
            CREATE TABLE chapter_text (
                chapter_id TEXT PRIMARY KEY REFERENCES chapters(id) ON DELETE CASCADE,
                text TEXT NOT NULL
            );
            CREATE VIRTUAL TABLE chapter_fts USING fts5(
                chapter_id UNINDEXED,
                text,
                tokenize = 'unicode61'
            );",
    },
    Migration {
        version: 11,
        context: "执行二期标注与进度迁移失败",
        sql: "ALTER TABLE annotations ADD COLUMN chapter_id TEXT;
            ALTER TABLE annotations ADD COLUMN cfi_end TEXT;
            ALTER TABLE annotations ADD COLUMN page INTEGER;
            ALTER TABLE annotations ADD COLUMN pboxes TEXT;
            ALTER TABLE annotations ADD COLUMN anchor_status TEXT NOT NULL DEFAULT 'ok';
            ALTER TABLE annotations ADD COLUMN source TEXT NOT NULL DEFAULT 'local';
            ALTER TABLE annotations ADD COLUMN deleted_at INTEGER;
            ALTER TABLE reading_progress ADD COLUMN chapter_id TEXT;
            ALTER TABLE reading_progress ADD COLUMN char_offset INTEGER;
            ALTER TABLE reading_progress ADD COLUMN stable_page INTEGER;",
    },
    Migration {
        version: 12,
        context: "执行知识库编译迁移失败",
        sql: "CREATE TABLE entities (
                id TEXT PRIMARY KEY,
                canonical_name TEXT NOT NULL,
                type TEXT NOT NULL,
                description TEXT,
                aliases_json TEXT NOT NULL DEFAULT '[]',
                merged_into TEXT REFERENCES entities(id),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE entity_sources (
                entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                first_cfi TEXT,
                PRIMARY KEY (entity_id, book_id)
            );
            CREATE TABLE relations (
                id TEXT PRIMARY KEY,
                src_entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                dst_entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                type TEXT NOT NULL,
                weight REAL NOT NULL DEFAULT 1,
                provenance_json TEXT NOT NULL,
                version INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE (src_entity_id, dst_entity_id, type)
            );
            CREATE TABLE concept_cards (
                id TEXT PRIMARY KEY,
                entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                definition TEXT NOT NULL,
                points_json TEXT NOT NULL DEFAULT '[]',
                source_cfis_json TEXT NOT NULL,
                version INTEGER NOT NULL,
                stale INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (entity_id, book_id, version)
            );
            CREATE TABLE compile_jobs (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                status TEXT NOT NULL CHECK (status IN
                    ('estimated','queued','running','paused','completed','failed','cancelled')),
                stage TEXT NOT NULL,
                progress REAL NOT NULL DEFAULT 0,
                cost_estimate REAL,
                cost_actual REAL,
                version INTEGER NOT NULL,
                checkpoint_json TEXT,
                error TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_compile_jobs_book ON compile_jobs(book_id, created_at DESC);
            CREATE TABLE wiki_pages (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                path TEXT NOT NULL,
                title TEXT,
                source_cfis_json TEXT NOT NULL DEFAULT '[]',
                version INTEGER NOT NULL,
                anchors_hash TEXT,
                compiled_at INTEGER,
                stale INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                UNIQUE (book_id, path)
            );
            CREATE INDEX idx_wiki_pages_book ON wiki_pages(book_id);",
    },
    Migration {
        version: 20,
        context: "执行 AI 账本迁移失败",
        sql: "CREATE TABLE ai_ledger (
                id TEXT PRIMARY KEY,
                plugin_id TEXT NOT NULL,
                task TEXT NOT NULL,
                provider TEXT NOT NULL,
                model TEXT NOT NULL,
                input_tokens INTEGER NOT NULL DEFAULT 0,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                cost REAL NOT NULL DEFAULT 0,
                currency TEXT NOT NULL DEFAULT 'CNY',
                run_id TEXT,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX idx_ai_ledger_created ON ai_ledger(created_at DESC);",
    },
    Migration {
        version: 30,
        context: "执行切分与向量索引迁移失败",
        sql: "CREATE TABLE chunks (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
                cfi TEXT,
                text TEXT NOT NULL,
                char_start INTEGER NOT NULL,
                char_end INTEGER NOT NULL,
                split_version INTEGER NOT NULL,
                model_version TEXT NOT NULL
            );
            CREATE INDEX idx_chunks_book ON chunks(book_id);
            CREATE TABLE chunk_vectors (
                chunk_id TEXT PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
                vector BLOB NOT NULL,
                dim INTEGER NOT NULL,
                norm REAL NOT NULL
            );
            CREATE VIRTUAL TABLE chunk_fts USING fts5(
                chunk_id UNINDEXED,
                text,
                tokenize = 'unicode61'
            );",
    },
    Migration {
        version: 40,
        context: "执行助手会话迁移失败",
        sql: "CREATE TABLE assistant_sessions (
                id TEXT PRIMARY KEY,
                scope TEXT NOT NULL CHECK (scope IN ('book','library')),
                book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
                title TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                CHECK ((scope = 'book' AND book_id IS NOT NULL) OR (scope = 'library' AND book_id IS NULL))
            );
            CREATE TABLE assistant_messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
                parent_id TEXT REFERENCES assistant_messages(id),
                role TEXT NOT NULL CHECK (role IN ('user','assistant','tool','summary')),
                content_json TEXT NOT NULL,
                ui_json TEXT,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX idx_assistant_messages_session ON assistant_messages(session_id, created_at);",
    },
    Migration {
        version: 50,
        context: "执行外部标注导入迁移失败",
        sql: "CREATE TABLE external_annotations (
                id TEXT PRIMARY KEY,
                source TEXT NOT NULL CHECK (source IN ('readwise','weread','foliate')),
                external_id TEXT NOT NULL,
                book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
                annotation_id TEXT REFERENCES annotations(id) ON DELETE SET NULL,
                raw_json TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'imported',
                imported_at INTEGER NOT NULL,
                UNIQUE (source, external_id)
            );
            CREATE INDEX idx_external_annotations_book
                ON external_annotations(book_id);",
    },
    Migration {
        version: 60,
        context: "执行翻译缓存迁移失败",
        sql: "CREATE TABLE translation_cache (
                cache_key TEXT PRIMARY KEY,
                book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
                section_index INTEGER NOT NULL,
                paragraph_id TEXT NOT NULL,
                source_hash TEXT NOT NULL,
                source_text TEXT,
                source_lang TEXT NOT NULL,
                target_lang TEXT NOT NULL,
                provider TEXT NOT NULL,
                model TEXT,
                prompt_version INTEGER NOT NULL,
                glossary_version INTEGER NOT NULL,
                translated_text TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                last_used_at INTEGER NOT NULL
            );
            CREATE INDEX idx_translation_cache_book
                ON translation_cache(book_id, section_index, target_lang);
            CREATE TABLE translation_chapters (
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                section_index INTEGER NOT NULL,
                target_lang TEXT NOT NULL,
                provider TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('partial','complete')),
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (book_id, section_index, target_lang)
            );",
    },
    Migration {
        version: 61,
        context: "执行知识库正文迁移失败",
        sql: "ALTER TABLE wiki_pages ADD COLUMN content TEXT NOT NULL DEFAULT '';",
    },
    Migration {
        version: 62,
        context: "执行章节正文指纹迁移失败",
        sql: "ALTER TABLE chapters ADD COLUMN text_hash TEXT NOT NULL DEFAULT '';",
    },
    Migration {
        version: 63,
        context: "执行 wiki 文件同步时间迁移失败",
        sql: "ALTER TABLE wiki_pages ADD COLUMN file_synced_at INTEGER;",
    },
    Migration {
        version: 64,
        context: "执行掌握度迁移失败",
        sql: "CREATE TABLE mastery (
                entity_id TEXT PRIMARY KEY REFERENCES entities(id) ON DELETE CASCADE,
                value REAL NOT NULL,
                confidence REAL NOT NULL,
                state TEXT NOT NULL CHECK (state IN ('untested','weak','learning','solid','mastered')),
                evidence_count INTEGER NOT NULL DEFAULT 0,
                last_evidence_at INTEGER,
                decay_params_json TEXT NOT NULL,
                model_version INTEGER NOT NULL,
                manual_override INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                CHECK (value >= 0 AND value <= 100),
                CHECK (confidence >= 0 AND confidence <= 1)
            );
            CREATE INDEX idx_mastery_state ON mastery(state, value);
            CREATE INDEX idx_mastery_updated ON mastery(updated_at DESC);
            CREATE TABLE mastery_evidence (
                id TEXT PRIMARY KEY,
                entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
                kind TEXT NOT NULL CHECK (kind IN ('choice_correct','choice_incorrect','short_answer','feynman','socratic','self_rating','manual')),
                polarity INTEGER NOT NULL CHECK (polarity IN (-1,0,1)),
                weight REAL NOT NULL,
                confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
                source_type TEXT NOT NULL,
                source_id TEXT NOT NULL,
                source_cfi TEXT,
                idempotency_key TEXT NOT NULL UNIQUE,
                note TEXT,
                created_at INTEGER NOT NULL,
                deleted_at INTEGER
            );
            CREATE INDEX idx_mastery_evidence_entity ON mastery_evidence(entity_id, created_at DESC);
            CREATE INDEX idx_mastery_evidence_book ON mastery_evidence(book_id);",
    },
    Migration {
        version: 65,
        context: "执行复习队列迁移失败",
        sql: "CREATE TABLE review_items (
                id TEXT PRIMARY KEY,
                entity_id TEXT NOT NULL UNIQUE REFERENCES entities(id) ON DELETE CASCADE,
                book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
                state TEXT NOT NULL CHECK (state IN ('new','learning','review','relearning')),
                due_at INTEGER NOT NULL,
                interval_days REAL NOT NULL DEFAULT 0,
                ease REAL NOT NULL DEFAULT 0,
                reps INTEGER NOT NULL DEFAULT 0,
                lapses INTEGER NOT NULL DEFAULT 0,
                last_rating TEXT,
                fsrs_json TEXT NOT NULL,
                params_version INTEGER NOT NULL,
                paused INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER,
                CHECK (paused IN (0,1))
            );
            CREATE INDEX idx_review_due ON review_items(deleted_at, paused, due_at);
            CREATE INDEX idx_review_book ON review_items(book_id);
            CREATE TABLE review_logs (
                id TEXT PRIMARY KEY,
                item_id TEXT NOT NULL REFERENCES review_items(id) ON DELETE CASCADE,
                rating TEXT NOT NULL CHECK (rating IN ('forgot','hazy','remembered')),
                reviewed_at INTEGER NOT NULL,
                due_before INTEGER NOT NULL,
                due_after INTEGER NOT NULL,
                elapsed_days INTEGER NOT NULL,
                scheduled_days INTEGER NOT NULL,
                stability REAL NOT NULL,
                difficulty REAL NOT NULL,
                params_version INTEGER NOT NULL
            );
            CREATE INDEX idx_review_logs_item ON review_logs(item_id, reviewed_at DESC);",
    },
    Migration {
        version: 66,
        context: "执行题库迁移失败",
        sql: "CREATE TABLE quiz_sets (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
                kind TEXT NOT NULL CHECK (kind IN ('chapter','selection','concept','review')),
                status TEXT NOT NULL CHECK (status IN ('draft','active','archived')),
                model TEXT NOT NULL,
                prompt_version INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX idx_quiz_sets_book ON quiz_sets(book_id, created_at DESC);
            CREATE TABLE quiz_questions (
                id TEXT PRIMARY KEY,
                set_id TEXT NOT NULL REFERENCES quiz_sets(id) ON DELETE CASCADE,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
                entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
                type TEXT NOT NULL CHECK (type IN ('single_choice','short_answer','summary')),
                stem TEXT NOT NULL,
                options_json TEXT,
                answer_json TEXT,
                explanation TEXT,
                rubric_json TEXT,
                source_cfis_json TEXT NOT NULL,
                wiki_page_id TEXT,
                wiki_version INTEGER,
                model TEXT NOT NULL,
                prompt_version INTEGER NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('draft','approved','retired')),
                stem_hash TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                retired_at INTEGER,
                UNIQUE (set_id, stem_hash)
            );
            CREATE INDEX idx_quiz_questions_book ON quiz_questions(book_id, status, created_at DESC);
            CREATE TABLE quiz_attempts (
                id TEXT PRIMARY KEY,
                set_id TEXT NOT NULL REFERENCES quiz_sets(id) ON DELETE CASCADE,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                mode TEXT NOT NULL CHECK (mode IN ('quiz','chapter_check','review')),
                started_at INTEGER NOT NULL,
                finished_at INTEGER
            );
            CREATE INDEX idx_quiz_attempts_set ON quiz_attempts(set_id, started_at DESC);
            CREATE TABLE quiz_answers (
                id TEXT PRIMARY KEY,
                attempt_id TEXT NOT NULL REFERENCES quiz_attempts(id) ON DELETE CASCADE,
                question_id TEXT NOT NULL REFERENCES quiz_questions(id) ON DELETE CASCADE,
                response_json TEXT NOT NULL,
                correct INTEGER,
                score REAL,
                confidence REAL,
                rubric_json TEXT,
                created_at INTEGER NOT NULL,
                CHECK (correct IS NULL OR correct IN (0,1))
            );
            CREATE INDEX idx_quiz_answers_attempt ON quiz_answers(attempt_id);",
    },
    Migration {
        version: 67,
        context: "执行学习会话与报告迁移失败",
        sql: "CREATE TABLE learning_sessions (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL CHECK (kind IN ('feynman','socratic')),
                book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
                entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
                status TEXT NOT NULL CHECK (status IN ('draft','active','paused','completed')),
                draft TEXT NOT NULL DEFAULT '',
                rubric_version INTEGER NOT NULL,
                prompt_version INTEGER NOT NULL,
                model TEXT,
                output_path TEXT,
                coverage_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                completed_at INTEGER
            );
            CREATE INDEX idx_learning_sessions_status ON learning_sessions(kind, status, updated_at DESC);
            CREATE TABLE learning_turns (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL REFERENCES learning_sessions(id) ON DELETE CASCADE,
                role TEXT NOT NULL CHECK (role IN ('user','assistant')),
                content TEXT NOT NULL,
                dimension TEXT,
                confidence REAL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX idx_learning_turns_session ON learning_turns(session_id, created_at);
            CREATE TABLE chapter_checks (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
                attempt_id TEXT REFERENCES quiz_attempts(id) ON DELETE SET NULL,
                status TEXT NOT NULL CHECK (status IN ('pending','shown','skipped','completed')),
                created_at INTEGER NOT NULL,
                shown_at INTEGER,
                skipped_at INTEGER,
                completed_at INTEGER,
                UNIQUE (book_id, chapter_id)
            );
            CREATE TABLE learning_reports (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                kind TEXT NOT NULL CHECK (kind IN ('understanding_map','feynman','comparison')),
                path TEXT NOT NULL,
                version INTEGER NOT NULL,
                stats_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE (book_id, kind, version)
            );",
    },
    Migration {
        version: 68,
        context: "执行助手写工具审计迁移失败",
        sql: "CREATE TABLE tool_audit (
                id TEXT PRIMARY KEY,
                tool_id TEXT NOT NULL,
                source_type TEXT NOT NULL,
                source_id TEXT NOT NULL,
                args_json TEXT NOT NULL,
                result_json TEXT NOT NULL,
                undo_json TEXT,
                created_at INTEGER NOT NULL,
                undone_at INTEGER
            );
            CREATE INDEX idx_tool_audit_created ON tool_audit(created_at DESC);",
    },
    Migration {
        version: 69,
        context: "执行出题质量记录迁移失败",
        sql: "CREATE TABLE quiz_generation_runs (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
                mode TEXT NOT NULL CHECK (mode IN ('quiz','chapter_check','review')),
                accepted INTEGER NOT NULL CHECK (accepted >= 0),
                discarded INTEGER NOT NULL CHECK (discarded >= 0),
                reasons_json TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX idx_quiz_generation_book ON quiz_generation_runs(book_id, created_at DESC);",
    },
    Migration {
        version: 70,
        context: "执行原版文档格式迁移失败",
        // 原版 Markdown / HTML / Word 直接入库，format 需要新增三种渲染器取值。
        // SQLite 不能修改 CHECK 约束，只能重建 books 表；外键在 migrate() 中临时关闭。
        sql: "CREATE TABLE books_v70 (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                author TEXT,
                language TEXT,
                format TEXT NOT NULL CHECK (format IN ('epub', 'pdf', 'txt', 'md', 'html', 'docx')),
                file_hash TEXT NOT NULL UNIQUE,
                file_name TEXT NOT NULL,
                cover_name TEXT,
                created_at INTEGER NOT NULL,
                last_opened_at INTEGER
            );
            INSERT INTO books_v70 (id, title, author, language, format, file_hash, file_name, cover_name, created_at, last_opened_at)
                SELECT id, title, author, language, format, file_hash, file_name, cover_name, created_at, last_opened_at FROM books;
            DROP TABLE books;
            ALTER TABLE books_v70 RENAME TO books;
            CREATE INDEX idx_books_last_opened ON books(last_opened_at DESC);",
    },
    Migration {
        version: 71,
        context: "执行知识库释义索引迁移失败",
        // 只加索引不改内容：知识库查词按实体名/别名、来源书、最新概念卡与 wiki 标题检索。
        sql: "CREATE INDEX idx_entities_name_nocase ON entities(canonical_name COLLATE NOCASE);
              CREATE INDEX idx_entity_sources_book ON entity_sources(book_id, entity_id);
              CREATE INDEX idx_concept_cards_lookup ON concept_cards(entity_id, book_id, version DESC);
              CREATE INDEX idx_wiki_pages_title ON wiki_pages(title COLLATE NOCASE);",
    },
    Migration {
        version: 72,
        context: "执行助手图运行时迁移失败",
        // LangGraph 检查点与写记录：会话树仍是产品真相，检查点只做运行态恢复。
        // state_type / metadata_type / value_type 记录序列化种类（json 或 bytes），
        // 保证自定义 saver 读回时能按原类型反序列化。
        sql: "CREATE TABLE assistant_threads (
                session_id TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
                branch_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                graph TEXT NOT NULL,
                schema_version INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (session_id, branch_id)
            );
            CREATE UNIQUE INDEX idx_assistant_threads_thread ON assistant_threads(thread_id);
            CREATE TABLE lg_checkpoints (
                thread_id TEXT NOT NULL,
                checkpoint_ns TEXT NOT NULL DEFAULT '',
                checkpoint_id TEXT NOT NULL,
                parent_id TEXT,
                step INTEGER NOT NULL,
                state_type TEXT NOT NULL DEFAULT 'json',
                state_json TEXT NOT NULL,
                metadata_type TEXT NOT NULL DEFAULT 'json',
                metadata_json TEXT,
                schema_version INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                bytes INTEGER NOT NULL,
                PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
            );
            CREATE INDEX idx_lg_checkpoints_thread ON lg_checkpoints(thread_id, created_at DESC);
            CREATE TABLE lg_writes (
                thread_id TEXT NOT NULL,
                checkpoint_ns TEXT NOT NULL DEFAULT '',
                checkpoint_id TEXT NOT NULL,
                task_id TEXT NOT NULL,
                task_path TEXT NOT NULL DEFAULT '',
                idx INTEGER NOT NULL,
                channel TEXT NOT NULL,
                value_type TEXT NOT NULL DEFAULT 'json',
                value_json TEXT NOT NULL,
                PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
            );
            CREATE INDEX idx_lg_writes_thread ON lg_writes(thread_id, checkpoint_id);
            CREATE TABLE assistant_confirmations (
                id TEXT PRIMARY KEY,
                run_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                kind TEXT NOT NULL CHECK (kind IN ('tool','compile')),
                name TEXT NOT NULL,
                summary_json TEXT NOT NULL,
                outcome TEXT NOT NULL CHECK (outcome IN ('allowed-once','rejected','cancelled','pending')),
                created_at INTEGER NOT NULL,
                decided_at INTEGER
            );
            CREATE INDEX idx_assistant_confirmations_pending
                ON assistant_confirmations(outcome, created_at DESC);",
    },
    Migration {
        version: 73,
        context: "执行助手画像与模式状态迁移失败",
        sql: "CREATE TABLE assistant_profile (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                source TEXT NOT NULL CHECK (source IN ('user','confirmed')),
                updated_at INTEGER NOT NULL
            );
            ALTER TABLE assistant_sessions ADD COLUMN mode_state_json TEXT;",
    },
    Migration {
        version: 74,
        context: "执行知识检索索引迁移失败",
        // 只建空表与索引状态；中文分词在启动回填时用 index_text() 处理。
        sql: "CREATE TABLE knowledge_index_state (
                key TEXT PRIMARY KEY,
                version INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE VIRTUAL TABLE wiki_fts USING fts5(
                page_id UNINDEXED,
                book_id UNINDEXED,
                title,
                text,
                tokenize = 'unicode61'
            );
            CREATE VIRTUAL TABLE domain_fts USING fts5(
                page_id UNINDEXED,
                domain_id UNINDEXED,
                title,
                text,
                tokenize = 'unicode61'
            );
            INSERT OR IGNORE INTO knowledge_index_state (key, version, updated_at)
                VALUES ('wiki_fts', 1, CAST(strftime('%s','now') AS INTEGER) * 1000);
            INSERT OR IGNORE INTO knowledge_index_state (key, version, updated_at)
                VALUES ('domain_fts', 1, CAST(strftime('%s','now') AS INTEGER) * 1000);",
    },
    Migration {
        version: 75,
        context: "执行领域对象迁移失败",
        sql: "CREATE TABLE domains (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                rules_json TEXT NOT NULL DEFAULT '{}',
                rules_version INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','archived')),
                created_by TEXT NOT NULL DEFAULT 'user'
                    CHECK (created_by IN ('user','assistant')),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE UNIQUE INDEX idx_domains_name ON domains(name COLLATE NOCASE);
            CREATE TABLE domain_books (
                domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                role TEXT NOT NULL DEFAULT 'core'
                    CHECK (role IN ('core','adjacent')),
                weight REAL NOT NULL DEFAULT 1
                    CHECK (weight > 0 AND weight <= 2),
                added_by TEXT NOT NULL DEFAULT 'user'
                    CHECK (added_by IN ('user','assistant')),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (domain_id, book_id)
            );
            CREATE INDEX idx_domain_books_book ON domain_books(book_id);
            CREATE TABLE domain_concepts (
                domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
                entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                mode TEXT NOT NULL CHECK (mode IN ('pin','exclude')),
                note TEXT,
                created_by TEXT NOT NULL DEFAULT 'user'
                    CHECK (created_by IN ('user','assistant')),
                created_at INTEGER NOT NULL,
                PRIMARY KEY (domain_id, entity_id)
            );
            CREATE INDEX idx_domain_concepts_entity ON domain_concepts(entity_id);
            CREATE TABLE domain_topics (
                id TEXT PRIMARY KEY,
                domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
                slug TEXT NOT NULL,
                title TEXT NOT NULL,
                summary TEXT NOT NULL DEFAULT '',
                entity_ids_json TEXT NOT NULL DEFAULT '[]',
                book_ids_json TEXT NOT NULL DEFAULT '[]',
                weight REAL NOT NULL DEFAULT 1,
                version INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (domain_id, slug)
            );
            CREATE INDEX idx_domain_topics_domain ON domain_topics(domain_id);",
    },
    Migration {
        version: 76,
        context: "执行领域页与任务迁移失败",
        sql: "CREATE TABLE domain_pages (
                id TEXT PRIMARY KEY,
                domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
                path TEXT NOT NULL,
                kind TEXT NOT NULL
                    CHECK (kind IN ('index','topic','comparison','open_questions')),
                topic_id TEXT REFERENCES domain_topics(id) ON DELETE SET NULL,
                title TEXT,
                source_book_ids_json TEXT NOT NULL DEFAULT '[]',
                entity_ids_json TEXT NOT NULL DEFAULT '[]',
                content TEXT NOT NULL DEFAULT '',
                version INTEGER NOT NULL,
                evidence_hash TEXT,
                compiled_at INTEGER,
                stale INTEGER NOT NULL DEFAULT 0,
                file_synced_at INTEGER,
                updated_at INTEGER NOT NULL,
                UNIQUE (domain_id, path)
            );
            CREATE INDEX idx_domain_pages_domain ON domain_pages(domain_id, kind);
            CREATE TABLE domain_jobs (
                id TEXT PRIMARY KEY,
                domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
                status TEXT NOT NULL CHECK (status IN
                    ('estimated','queued','running','paused','completed','failed','cancelled')),
                stage TEXT NOT NULL,
                progress REAL NOT NULL DEFAULT 0,
                cost_estimate REAL,
                cost_actual REAL,
                version INTEGER NOT NULL,
                input_hash TEXT,
                warnings_json TEXT NOT NULL DEFAULT '[]',
                checkpoint_json TEXT,
                error TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_domain_jobs_domain ON domain_jobs(domain_id, created_at DESC);
            CREATE TRIGGER trg_domain_books_stale
            AFTER DELETE ON domain_books
            BEGIN
                UPDATE domain_pages SET stale = 1,
                    updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000
                WHERE domain_id = OLD.domain_id;
            END;",
    },
    Migration {
        version: 77,
        context: "执行知识变更单与冲突迁移失败",
        sql: "CREATE TABLE knowledge_changes (
                id TEXT PRIMARY KEY,
                scope TEXT NOT NULL CHECK (scope IN ('book','domain','library')),
                owner_id TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL,
                intent TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL CHECK (status IN
                    ('draft','previewed','applied','rejected','reverted','failed')),
                ops_json TEXT NOT NULL,
                impact_json TEXT,
                base_json TEXT,
                actor TEXT NOT NULL CHECK (actor IN ('user','assistant')),
                session_id TEXT,
                message_id TEXT,
                applied_at INTEGER,
                reverted_at INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_changes_status ON knowledge_changes(status, created_at DESC);
            CREATE INDEX idx_changes_owner ON knowledge_changes(scope, owner_id, created_at DESC);
            CREATE TABLE knowledge_conflicts (
                id TEXT PRIMARY KEY,
                scope TEXT NOT NULL CHECK (scope IN ('book','domain','library')),
                owner_id TEXT NOT NULL DEFAULT '',
                kind TEXT NOT NULL CHECK (kind IN
                    ('definition_divergence','relation_contradiction',
                     'attribution_mismatch','alias_collision','entity_identity')),
                severity TEXT NOT NULL CHECK (severity IN ('low','medium','high')),
                status TEXT NOT NULL CHECK (status IN ('open','resolved','dismissed')),
                subject_key TEXT NOT NULL,
                detection_key TEXT NOT NULL UNIQUE,
                left_json TEXT NOT NULL,
                right_json TEXT NOT NULL,
                resolution_json TEXT,
                detected_at INTEGER NOT NULL,
                resolved_at INTEGER,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_conflicts_scope ON knowledge_conflicts(scope, owner_id, status);
            CREATE INDEX idx_conflicts_subject ON knowledge_conflicts(subject_key, status);",
    },
    Migration {
        version: 78,
        context: "执行学习质量迁移失败",
        // 只加列、加表，不改既有 CHECK；枚举在 Rust 侧校验。
        sql: "ALTER TABLE quiz_answers ADD COLUMN predicted_confidence REAL;
            ALTER TABLE quiz_answers ADD COLUMN attribution TEXT;
            ALTER TABLE quiz_answers ADD COLUMN attribution_note TEXT;
            ALTER TABLE quiz_questions ADD COLUMN form TEXT;
            ALTER TABLE quiz_questions ADD COLUMN variant_of TEXT;
            ALTER TABLE review_logs ADD COLUMN predicted_confidence REAL;
            ALTER TABLE review_logs ADD COLUMN verdict TEXT;
            CREATE TABLE retest_items (
                id TEXT PRIMARY KEY,
                entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
                source_question_id TEXT REFERENCES quiz_questions(id) ON DELETE SET NULL,
                source_attempt_id TEXT REFERENCES quiz_attempts(id) ON DELETE SET NULL,
                due_at INTEGER NOT NULL,
                streak INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL CHECK (status IN ('open','closed')) DEFAULT 'open',
                stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0,1)),
                last_answered_at INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_retest_due ON retest_items(status, stale, due_at);
            CREATE INDEX idx_retest_entity ON retest_items(entity_id, status);
            CREATE TABLE concept_card_notes (
                entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                definition TEXT,
                example TEXT,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (entity_id, book_id)
            );",
    },
    Migration {
        version: 79,
        context: "执行编译发布迁移失败",
        // 单元产物按任务隔离，供杀进程后续跑；版本行与书籍当前指针支撑原子发布。
        sql: "CREATE TABLE compile_units (
                run_id TEXT NOT NULL,
                unit_id TEXT NOT NULL,
                book_id TEXT NOT NULL,
                unit_hash TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN
                    ('pending','running','done','failed','skipped')),
                artifact_json TEXT,
                attempts INTEGER NOT NULL DEFAULT 0,
                error TEXT,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (run_id, unit_id)
            );
            CREATE INDEX idx_compile_units_book ON compile_units(book_id, unit_hash);
            CREATE TABLE compile_versions (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                version INTEGER NOT NULL,
                job_id TEXT NOT NULL,
                depth TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('published','superseded')),
                counts_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE (book_id, version)
            );
            ALTER TABLE books ADD COLUMN active_compile_version INTEGER;",
    },
    Migration {
        version: 80,
        context: "执行长尾格式迁移失败",
        // MOBI/AZW3/FB2/CBZ 直接入库；SQLite 不能修改 CHECK 约束，只能重建 books 表。
        sql: "CREATE TABLE books_v80 (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                author TEXT,
                language TEXT,
                format TEXT NOT NULL CHECK (format IN (
                    'epub', 'pdf', 'txt', 'md', 'html', 'docx',
                    'mobi', 'azw', 'azw3', 'fb2', 'fbz', 'cbz'
                )),
                file_hash TEXT NOT NULL UNIQUE,
                file_name TEXT NOT NULL,
                cover_name TEXT,
                created_at INTEGER NOT NULL,
                last_opened_at INTEGER,
                active_compile_version INTEGER
            );
            INSERT INTO books_v80 (
                id, title, author, language, format, file_hash, file_name,
                cover_name, created_at, last_opened_at, active_compile_version
            )
                SELECT id, title, author, language, format, file_hash, file_name,
                    cover_name, created_at, last_opened_at, active_compile_version
                FROM books;
            DROP TABLE books;
            ALTER TABLE books_v80 RENAME TO books;
            CREATE INDEX idx_books_last_opened ON books(last_opened_at DESC);",
    },
    Migration {
        // 81 预留给四期同步；合集从 82 开始。
        version: 82,
        context: "执行合集迁移失败",
        sql: "CREATE TABLE collections (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            ALTER TABLE books ADD COLUMN collection_id TEXT REFERENCES collections(id) ON DELETE SET NULL;
            CREATE INDEX idx_books_collection ON books(collection_id);",
    },
    Migration {
        version: 83,
        context: "执行学习项目迁移失败",
        // 项目只存目标与书单关系；进度、掌握度、复习到期全部实时从既有表算。
        sql: "CREATE TABLE learning_projects (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                goal TEXT NOT NULL DEFAULT '',
                kind TEXT NOT NULL CHECK (kind IN ('single','multi')),
                domain_id TEXT REFERENCES domains(id) ON DELETE SET NULL,
                status TEXT NOT NULL CHECK (status IN ('active','archived')),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_learning_projects_status
                ON learning_projects(status, updated_at DESC);
            CREATE TABLE learning_project_books (
                project_id TEXT NOT NULL REFERENCES learning_projects(id) ON DELETE CASCADE,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                position INTEGER NOT NULL DEFAULT 0,
                role TEXT NOT NULL DEFAULT 'core' CHECK (role IN ('core','reference')),
                created_at INTEGER NOT NULL,
                PRIMARY KEY (project_id, book_id)
            );
            CREATE INDEX idx_learning_project_books_book
                ON learning_project_books(book_id);",
    },
    Migration {
        // 84：合集升级为阅读项目；历史书补单书项目，历史合集补根层书节点。
        // 旧版本曾在关闭外键时删合集，可能留下指向已删合集的 collection_id；
        // 这种悬挂引用会让下面的 book 节点插入撞外键，先清成「无项目」再补单书项目。
        version: 84,
        context: "执行阅读项目迁移失败",
        sql: "UPDATE books SET collection_id = NULL
                WHERE collection_id IS NOT NULL
                  AND collection_id NOT IN (SELECT id FROM collections);
            ALTER TABLE collections RENAME TO projects;
            ALTER TABLE books RENAME COLUMN collection_id TO project_id;
            DROP INDEX IF EXISTS idx_books_collection;
            CREATE INDEX idx_books_project ON books(project_id);
            ALTER TABLE projects ADD COLUMN source_path TEXT;
            ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'folder';
            CREATE TABLE project_nodes (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                parent_id TEXT REFERENCES project_nodes(id) ON DELETE CASCADE,
                kind TEXT NOT NULL CHECK (kind IN ('folder', 'book')),
                name TEXT NOT NULL,
                relative_path TEXT NOT NULL,
                book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
                position INTEGER NOT NULL DEFAULT 0,
                UNIQUE (project_id, relative_path)
            );
            CREATE INDEX idx_project_nodes_project ON project_nodes(project_id);
            CREATE INDEX idx_project_nodes_parent ON project_nodes(parent_id);
            CREATE INDEX idx_project_nodes_book ON project_nodes(book_id);
            INSERT INTO project_nodes (id, project_id, parent_id, kind, name, relative_path, book_id, position)
                SELECT 'node-' || b.id, b.project_id, NULL, 'book',
                    COALESCE(NULLIF(b.title, ''), b.file_name), b.file_name, b.id, 0
                FROM books b
                WHERE b.project_id IS NOT NULL;
            INSERT INTO projects (id, title, created_at, kind, source_path)
                SELECT 'project-' || b.id, COALESCE(NULLIF(b.title, ''), b.file_name), b.created_at, 'single', NULL
                FROM books b
                WHERE b.project_id IS NULL;
            UPDATE books SET project_id = 'project-' || id WHERE project_id IS NULL;
            INSERT INTO project_nodes (id, project_id, parent_id, kind, name, relative_path, book_id, position)
                SELECT 'node-' || b.id, b.project_id, NULL, 'book',
                    COALESCE(NULLIF(b.title, ''), b.file_name), b.file_name, b.id, 0
                FROM books b
                WHERE NOT EXISTS (SELECT 1 FROM project_nodes n WHERE n.book_id = b.id);",
    },
    Migration {
        // 85：记录每本书是从哪个网盘/链接导入的。链接已去掉提取码与签名参数。
        version: 85,
        context: "执行云盘来源迁移失败",
        sql: "CREATE TABLE cloud_book_sources (
                book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
                provider TEXT NOT NULL,
                remote_id TEXT,
                remote_name TEXT NOT NULL,
                account TEXT,
                source_url TEXT,
                imported_at INTEGER NOT NULL
            );
            CREATE INDEX idx_cloud_book_sources_remote
                ON cloud_book_sources(provider, remote_id);",
    },
    Migration {
        // 86：学习记录托管。数据集由插件声明、内核登记；记录归用户所有，内核托管。
        version: 86,
        context: "执行学习记录托管迁移失败",
        sql: "CREATE TABLE plugin_datasets (
                plugin_id TEXT NOT NULL,
                dataset_id TEXT NOT NULL,
                schema_version INTEGER NOT NULL,
                scope TEXT NOT NULL CHECK(scope IN ('book', 'library', 'global')),
                retention TEXT NOT NULL DEFAULT 'keep' CHECK(retention IN ('keep', 'plugin')),
                exportable INTEGER NOT NULL DEFAULT 1,
                registered_at INTEGER NOT NULL,
                PRIMARY KEY (plugin_id, dataset_id)
            );
            CREATE TABLE learning_records (
                id TEXT NOT NULL,
                plugin_id TEXT NOT NULL,
                dataset_id TEXT NOT NULL,
                scope TEXT NOT NULL CHECK(scope IN ('book', 'library', 'global')),
                owner_id TEXT,
                schema_version INTEGER NOT NULL,
                payload_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (plugin_id, dataset_id, id)
            );
            CREATE INDEX idx_learning_records_owner
                ON learning_records(plugin_id, dataset_id, owner_id, updated_at);",
    },
    Migration {
        version: 87,
        context: "执行运行时 trace 与评测迁移失败",
        sql: "CREATE TABLE runtime_traces (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                run_id TEXT,
                plugin_id TEXT,
                provider_id TEXT,
                slot TEXT,
                method TEXT,
                task TEXT,
                model TEXT,
                status TEXT NOT NULL,
                duration_ms INTEGER,
                input_tokens INTEGER,
                output_tokens INTEGER,
                error TEXT,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX idx_runtime_traces_kind ON runtime_traces(kind, created_at);
            CREATE TABLE eval_runs (
                id TEXT PRIMARY KEY,
                suite TEXT NOT NULL,
                case_id TEXT NOT NULL,
                query TEXT NOT NULL,
                metrics_json TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX idx_eval_runs_suite ON eval_runs(suite, created_at);",
    },
    Migration {
        version: 88,
        context: "执行助手过程数据 trace 迁移失败",
        sql: "CREATE TABLE assistant_runs (
                id TEXT PRIMARY KEY,
                trace_id TEXT NOT NULL,
                session_id TEXT,
                branch_id TEXT,
                thread_id TEXT,
                parent_run_id TEXT,
                scope TEXT,
                mode TEXT,
                provider TEXT,
                model TEXT,
                prompt_version TEXT NOT NULL,
                app_version TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN
                    ('running','completed','aborted','failed','interrupted')),
                finish_reason TEXT,
                step_count INTEGER NOT NULL DEFAULT 0,
                model_calls INTEGER NOT NULL DEFAULT 0,
                tool_calls INTEGER NOT NULL DEFAULT 0,
                input_tokens INTEGER NOT NULL DEFAULT 0,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                cost_cny REAL NOT NULL DEFAULT 0,
                context_chars INTEGER NOT NULL DEFAULT 0,
                needs_recall INTEGER NOT NULL DEFAULT 0,
                recall_attempts INTEGER NOT NULL DEFAULT 0,
                recall_expanded INTEGER NOT NULL DEFAULT 0,
                recall_final_window TEXT,
                recall_final_passages INTEGER NOT NULL DEFAULT 0,
                recall_verdict TEXT,
                repair_count INTEGER NOT NULL DEFAULT 0,
                no_evidence INTEGER NOT NULL DEFAULT 0,
                citation_count INTEGER NOT NULL DEFAULT 0,
                recall_ms INTEGER NOT NULL DEFAULT 0,
                recall_chars INTEGER NOT NULL DEFAULT 0,
                ttft_ms INTEGER,
                duration_ms INTEGER,
                error_code TEXT,
                error_message TEXT,
                started_at INTEGER NOT NULL,
                ended_at INTEGER,
                last_event_at INTEGER NOT NULL
            );
            CREATE INDEX idx_runs_started ON assistant_runs(started_at DESC);
            CREATE INDEX idx_runs_status ON assistant_runs(status, started_at DESC);
            CREATE INDEX idx_runs_session ON assistant_runs(session_id, started_at DESC);
            CREATE TABLE assistant_run_events (
                run_id TEXT NOT NULL REFERENCES assistant_runs(id) ON DELETE CASCADE,
                seq INTEGER NOT NULL,
                ts INTEGER NOT NULL,
                type TEXT NOT NULL,
                span_id TEXT,
                parent_span_id TEXT,
                payload_json TEXT NOT NULL,
                payload_bytes INTEGER NOT NULL,
                PRIMARY KEY (run_id, seq)
            );
            CREATE TABLE assistant_feedback (
                id TEXT PRIMARY KEY,
                run_id TEXT NOT NULL REFERENCES assistant_runs(id) ON DELETE CASCADE,
                message_id TEXT,
                rating TEXT NOT NULL CHECK (rating IN ('up','down')),
                reason TEXT,
                note TEXT,
                created_at INTEGER NOT NULL,
                UNIQUE (run_id, message_id)
            );
            CREATE INDEX idx_feedback_run ON assistant_feedback(run_id);",
    },
    Migration {
        // 89：章节知识骨架 ChapterRecord（技术方案 §4.6）。记录是骨架唯一事实源，
        // 图谱/检索/出题/学习都从它派生；relations 加 origin 区分 authored/body/manual。
        version: 89,
        context: "执行章节知识骨架迁移失败",
        sql: "CREATE TABLE chapter_records (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
                record_version INTEGER NOT NULL,
                schema_version INTEGER NOT NULL,
                status TEXT NOT NULL CHECK (status IN
                    ('uncompiled','partial','complete','skipped','stale')),
                source_hash TEXT NOT NULL,
                extract_version TEXT NOT NULL,
                prompt_version TEXT NOT NULL,
                model TEXT,
                thesis TEXT,
                thesis_cfi TEXT,
                structure_json TEXT NOT NULL DEFAULT '[]',
                key_points_json TEXT NOT NULL DEFAULT '[]',
                layers_json TEXT NOT NULL DEFAULT '{}',
                coverage_json TEXT NOT NULL DEFAULT '{}',
                content_hash TEXT NOT NULL,
                compiled_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (chapter_id, record_version)
            );
            CREATE INDEX idx_chapter_records_book ON chapter_records(book_id, status);
            CREATE TABLE chapter_record_entities (
                record_id TEXT NOT NULL REFERENCES chapter_records(id) ON DELETE CASCADE,
                entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                role TEXT NOT NULL CHECK (role IN ('core','support','mention')),
                weight REAL NOT NULL DEFAULT 1,
                first_cfi TEXT,
                PRIMARY KEY (record_id, entity_id)
            );
            CREATE INDEX idx_record_entities_entity ON chapter_record_entities(entity_id);
            ALTER TABLE relations ADD COLUMN origin TEXT NOT NULL DEFAULT 'body';
            ALTER TABLE relations ADD COLUMN record_id TEXT;
            ALTER TABLE relations ADD COLUMN key_point_id TEXT;
            ALTER TABLE quiz_questions ADD COLUMN record_id TEXT;
            ALTER TABLE quiz_questions ADD COLUMN record_version INTEGER;
            ALTER TABLE quiz_questions ADD COLUMN key_point_id TEXT;
            ALTER TABLE mastery_evidence ADD COLUMN key_point_id TEXT;",
    },
    Migration {
        // 90：骨架检索表。只索引记录本身（论点/要点/概念），原文仍走 chunks，两级召回由此成立。
        version: 90,
        context: "执行骨架检索表迁移失败",
        sql: "CREATE VIRTUAL TABLE chapter_record_fts USING fts5(
                chapter_id UNINDEXED,
                thesis,
                key_points,
                concepts,
                tokenize='unicode61'
            );",
    },
    Migration {
        // 91：trace 可归因到章与阶段，编译任务留下阶段时间线。
        version: 91,
        context: "执行 trace 归因与编译阶段事件迁移失败",
        sql: "ALTER TABLE runtime_traces ADD COLUMN usage_id TEXT;
            ALTER TABLE runtime_traces ADD COLUMN chapter_id TEXT;
            ALTER TABLE runtime_traces ADD COLUMN stage TEXT;
            ALTER TABLE runtime_traces ADD COLUMN segment INTEGER;
            CREATE TABLE compile_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_id TEXT NOT NULL,
                stage TEXT NOT NULL,
                status TEXT NOT NULL,
                progress REAL NOT NULL DEFAULT 0,
                at INTEGER NOT NULL
            );
            CREATE INDEX idx_compile_events_job ON compile_events(job_id, at);",
    },
    Migration {
        // 92：记录关系落库。记录生成的关系此前只进 JSON，图谱读 relations 表时全丢；
        // 单独成表按记录版本替换，避免与编译期关系（relations 表）互相覆盖或误删。
        version: 92,
        context: "执行记录关系表迁移失败",
        sql: "CREATE TABLE chapter_record_relations (
                record_id TEXT NOT NULL REFERENCES chapter_records(id) ON DELETE CASCADE,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
                src_entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                dst_entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                type TEXT NOT NULL,
                weight REAL NOT NULL DEFAULT 1,
                origin TEXT NOT NULL DEFAULT 'authored'
                    CHECK (origin IN ('authored','body','manual')),
                provenance_json TEXT NOT NULL DEFAULT '[]',
                PRIMARY KEY (record_id, src_entity_id, dst_entity_id, type)
            );
            CREATE INDEX idx_record_relations_book ON chapter_record_relations(book_id);
            CREATE INDEX idx_record_relations_src ON chapter_record_relations(src_entity_id);
            CREATE INDEX idx_record_relations_dst ON chapter_record_relations(dst_entity_id);",
    },
    Migration {
        // 93：助手记忆。episodic 是每会话一段可复用的摘要；semantic 是跨会话的少量事实/偏好。
        // 两者都是派生数据，只加表不改旧表；旧库升级后查询为空，行为与 v1 一致。
        version: 93,
        context: "执行助手记忆表迁移失败",
        sql: "CREATE TABLE assistant_episodes (
                session_id TEXT PRIMARY KEY REFERENCES assistant_sessions(id) ON DELETE CASCADE,
                covered_until TEXT NOT NULL,
                covered_count INTEGER NOT NULL,
                source_hash TEXT NOT NULL,
                summary TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE assistant_memories (
                id TEXT PRIMARY KEY,
                scope TEXT NOT NULL CHECK (scope IN ('book','library')),
                book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
                kind TEXT NOT NULL CHECK (kind IN ('fact','preference')),
                content TEXT NOT NULL,
                source_session_id TEXT,
                source_message_id TEXT,
                confidence REAL NOT NULL DEFAULT 0.6,
                status TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','archived','deleted')),
                created_at INTEGER NOT NULL,
                last_used_at INTEGER,
                use_count INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX idx_assistant_memories_scope
                ON assistant_memories(scope, book_id, status, last_used_at);",
    },
    Migration {
        // 94：偏好改为跨书生效。迁移 93 刚落地时偏好写在 book scope，
        // 这里统一挪到 library；事实仍留在原书，不动。
        version: 94,
        context: "执行助手偏好作用域迁移失败",
        sql: "UPDATE assistant_memories
              SET scope = 'library', book_id = NULL
              WHERE kind = 'preference' AND scope = 'book';",
    },
    Migration {
        // 95：写工具幂等。tool_call_id 来自模型调用 id，按 source_id 作用域唯一；
        // status 记录 running/done/failed，崩溃残留可在下次启动时标成 failed。
        // 旧行保持 done，tool_call_id 为 NULL，不影响历史撤销。
        version: 95,
        context: "执行写工具幂等迁移失败",
        sql: "ALTER TABLE tool_audit ADD COLUMN tool_call_id TEXT;
              ALTER TABLE tool_audit ADD COLUMN status TEXT NOT NULL DEFAULT 'done'
                  CHECK (status IN ('running','done','failed'));
              CREATE UNIQUE INDEX idx_tool_audit_tool_call
                  ON tool_audit(source_id, tool_call_id)
                  WHERE tool_call_id IS NOT NULL;",
    },
    Migration {
        // 96：记忆补算任务。会话关闭后仍要能补算，任务本身必须落库；
        // 每会话至多一行（upsert），成功即删，失败按 attempts 上限收口。
        version: 96,
        context: "执行记忆补算任务迁移失败",
        sql: "CREATE TABLE assistant_consolidation_jobs (
                session_id TEXT PRIMARY KEY,
                book_id TEXT,
                scope TEXT NOT NULL,
                due_at INTEGER NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_consolidation_due ON assistant_consolidation_jobs(due_at);",
    },
    Migration {
        // 97：项目 revision 与范围快照。revision 在目标/书单/状态等影响任务语义的
        // 修改后递增；快照固化一次运行读到的书单与书籍内容版本，project 行删除后
        // 快照保留用于诊断（project_id 置空）。
        version: 97,
        context: "执行项目范围快照迁移失败",
        sql: "ALTER TABLE learning_projects ADD COLUMN revision TEXT NOT NULL DEFAULT '1';
              CREATE TABLE project_scope_snapshots (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL CHECK (kind IN ('project','book','library')),
                project_id TEXT REFERENCES learning_projects(id) ON DELETE SET NULL,
                project_revision TEXT,
                bound_chapter_index INTEGER,
                digest TEXT NOT NULL,
                created_at INTEGER NOT NULL
              );
              CREATE TABLE project_scope_members (
                snapshot_id TEXT NOT NULL REFERENCES project_scope_snapshots(id) ON DELETE CASCADE,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                source_revision TEXT NOT NULL,
                PRIMARY KEY (snapshot_id, book_id)
              );
              CREATE INDEX idx_project_scope_members_book ON project_scope_members(book_id);",
    },
    Migration {
        // 98：AI 预算共享预留账本。预留按调用签发并原子占用当日额度，成功按实际
        // 用量结算，取消才释放；过期预留按 unknown 计一次请求，避免并发窗口内免费放行。
        version: 98,
        context: "执行 AI 预算预留迁移失败",
        sql: "ALTER TABLE ai_ledger ADD COLUMN usage_known INTEGER NOT NULL DEFAULT 1;
              CREATE TABLE ai_budget_reservations (
                id TEXT PRIMARY KEY,
                owner TEXT NOT NULL,
                task TEXT NOT NULL,
                provider TEXT NOT NULL,
                model TEXT NOT NULL,
                estimated_calls INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL CHECK (status IN ('reserved','settled','released','expired')),
                usage_known INTEGER NOT NULL DEFAULT 1,
                settlement_id TEXT,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                settled_at INTEGER
              );
              CREATE INDEX idx_ai_budget_owner ON ai_budget_reservations(owner, status, created_at);
              CREATE INDEX idx_ai_budget_expiry ON ai_budget_reservations(status, expires_at);",
    },
    Migration {
        // 99：插件产物草稿与发布 envelope。草稿只进宿主草稿区（有配额），
        // 用户确认后同一事务写 artifacts；发布内容由宿主持有，插件卸载不清除。
        version: 99,
        context: "执行插件产物草稿迁移失败",
        sql: "CREATE TABLE artifact_proposals (
                id TEXT PRIMARY KEY,
                plugin_id TEXT NOT NULL,
                plugin_version TEXT NOT NULL,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                owner_kind TEXT NOT NULL CHECK (owner_kind IN ('book','project','library','plugin')),
                owner_id TEXT,
                content_schema_id TEXT NOT NULL,
                content_schema_version INTEGER NOT NULL,
                content_json TEXT NOT NULL,
                fallback_media_type TEXT NOT NULL
                    CHECK (fallback_media_type IN ('text/markdown','text/plain')),
                fallback_text TEXT NOT NULL,
                evidence_refs_json TEXT NOT NULL DEFAULT '[]',
                skill_ref TEXT,
                run_id TEXT,
                input_hash TEXT NOT NULL,
                revision TEXT NOT NULL DEFAULT '1',
                status TEXT NOT NULL
                    CHECK (status IN ('draft','commit_requested','committed','discarded')),
                artifact_id TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_artifact_proposals_plugin
                ON artifact_proposals(plugin_id, status, created_at);
            CREATE INDEX idx_artifact_proposals_status
                ON artifact_proposals(status, created_at);
            CREATE TABLE artifacts (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                owner_kind TEXT NOT NULL,
                owner_id TEXT,
                revision TEXT NOT NULL,
                content_schema_id TEXT NOT NULL,
                content_schema_version INTEGER NOT NULL,
                content_json TEXT NOT NULL,
                fallback_media_type TEXT NOT NULL,
                fallback_text TEXT NOT NULL,
                provenance_json TEXT NOT NULL,
                publication TEXT NOT NULL CHECK (publication IN ('draft','published','archived')),
                freshness TEXT NOT NULL CHECK (freshness IN ('current','stale','unknown')),
                plugin_id TEXT NOT NULL,
                proposal_id TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_artifacts_created ON artifacts(created_at DESC);",
    },
    Migration {
        // 100：产物审计日志。发布、丢弃与过期标记追加写一条，
        // 与对应写入同一事务，供宿主核对回执与实际提交一致。
        version: 100,
        context: "执行产物审计日志迁移失败",
        sql: "CREATE TABLE artifact_events (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                artifact_id TEXT,
                proposal_id TEXT,
                event TEXT NOT NULL CHECK (event IN ('committed','discarded','marked_stale')),
                reason TEXT,
                at INTEGER NOT NULL
            );
            CREATE INDEX idx_artifact_events_artifact ON artifact_events(artifact_id, seq);
            CREATE INDEX idx_artifact_events_at ON artifact_events(at DESC);",
    },
    Migration {
        // 101：人工编辑产物形成新 revision，日志增加 revised 事件；
        // SQLite 不能改 CHECK，按官方建议重建表并原样搬移旧行。
        version: 101,
        context: "执行产物编辑日志迁移失败",
        sql: "ALTER TABLE artifact_events RENAME TO artifact_events_v100;
            CREATE TABLE artifact_events (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                artifact_id TEXT,
                proposal_id TEXT,
                event TEXT NOT NULL
                    CHECK (event IN ('committed','discarded','marked_stale','revised')),
                reason TEXT,
                at INTEGER NOT NULL
            );
            INSERT INTO artifact_events (seq, artifact_id, proposal_id, event, reason, at)
                SELECT seq, artifact_id, proposal_id, event, reason, at FROM artifact_events_v100;
            DROP TABLE artifact_events_v100;
            CREATE INDEX idx_artifact_events_artifact ON artifact_events(artifact_id, seq);
            CREATE INDEX idx_artifact_events_at ON artifact_events(at DESC);",
    },
    Migration {
        version: 102,
        context: "执行书库标记和词句收藏迁移失败",
        sql: "ALTER TABLE books ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1));
            ALTER TABLE books ADD COLUMN read_later INTEGER NOT NULL DEFAULT 0 CHECK (read_later IN (0, 1));
            CREATE TABLE saved_passages (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                cfi TEXT NOT NULL,
                quote TEXT NOT NULL,
                section INTEGER NOT NULL,
                fraction REAL NOT NULL,
                chapter TEXT,
                language TEXT,
                anchor TEXT,
                anchor_kind TEXT,
                created_at INTEGER NOT NULL,
                UNIQUE (book_id, cfi, quote)
            );
            CREATE INDEX idx_saved_passages_created ON saved_passages(created_at DESC, id DESC);",
    },
    Migration {
        version: 103,
        context: "执行书库回收站迁移失败",
        sql: "ALTER TABLE books ADD COLUMN trashed_at INTEGER;
            CREATE INDEX idx_books_trashed_at ON books(trashed_at DESC)
                WHERE trashed_at IS NOT NULL;
            CREATE VIEW active_books AS SELECT * FROM books WHERE trashed_at IS NULL;
            CREATE TRIGGER trg_book_trash_domain_stale
            AFTER UPDATE OF trashed_at ON books
            WHEN (OLD.trashed_at IS NULL) <> (NEW.trashed_at IS NULL)
            BEGIN
                UPDATE domain_pages SET stale = 1,
                    updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000
                WHERE domain_id IN (SELECT domain_id FROM domain_books WHERE book_id = NEW.id);
            END;",
    },
    Migration {
        version: 104,
        context: "执行领域页可见性迁移失败",
        sql: "CREATE VIEW visible_domain_pages AS
            SELECT p.* FROM domain_pages p
            WHERE NOT EXISTS (
                SELECT 1 FROM json_each(
                    CASE WHEN json_valid(p.source_book_ids_json) THEN p.source_book_ids_json ELSE '[]' END
                ) source
                WHERE source.type = 'text'
                  AND NOT EXISTS (SELECT 1 FROM active_books b WHERE b.id = source.value)
            );",
    },
];

pub(crate) fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at INTEGER NOT NULL
        );",
    )
    .map_err(|error| format!("初始化迁移表失败：{error}"))?;

    let current: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取迁移版本失败：{error}"))?;

    if current > SCHEMA_VERSION {
        return Err(format!(
            "数据库版本 {current} 高于当前应用支持的 {SCHEMA_VERSION}，请升级应用后再打开"
        ));
    }
    // 骨架索引的切分方式随版本变过；状态行缺失或落后时按当前规则重写一遍。
    crate::chapter_record::ensure_record_fts(conn)?;
    if current == SCHEMA_VERSION {
        return Ok(());
    }

    // v70 重建 books 表：子表外键指向 books(id)，DROP 前必须关掉外键约束。
    // PRAGMA 在事务内不生效，只能在开事务之前切换。
    // 70 与 80 都会重建 books 表；跨过任一版本时都要临时关闭外键。
    let rebuild_books = current < 80;
    if rebuild_books {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|error| format!("关闭外键约束失败：{error}"))?;
    }

    // 整条迁移链共用一个事务：任一步失败则全部回滚，库仍停留在迁移前版本
    let now = now_millis();
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启迁移事务失败：{error}"))?;

    for migration in MIGRATIONS.iter().filter(|item| current < item.version) {
        apply_migration(
            &transaction,
            migration.version,
            now,
            migration.context,
            migration.sql,
        )?;
    }

    transaction
        .commit()
        .map_err(|error| format!("提交迁移失败：{error}"))?;

    if rebuild_books {
        let violations: i64 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .map_err(|error| format!("检查外键完整性失败：{error}"))?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|error| format!("启用外键约束失败：{error}"))?;
        if violations > 0 {
            return Err(format!("迁移后存在 {violations} 条外键孤儿记录"));
        }
    }
    Ok(())
}

fn apply_migration(
    transaction: &Connection,
    version: i64,
    now: i64,
    context: &str,
    sql: &str,
) -> Result<(), String> {
    transaction
        .execute_batch(sql)
        .map_err(|error| format!("{context}：{error}"))?;
    transaction
        .execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![version, now],
        )
        .map_err(|error| format!("记录迁移版本失败：{error}"))?;
    Ok(())
}

#[cfg(test)]
#[path = "tests/schema.rs"]
mod tests;
