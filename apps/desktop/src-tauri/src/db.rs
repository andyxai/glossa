//! SQLite repositories. Schema migrations and domain operations have separate owners.
// Keep the public db API stable for native commands and other repositories.

pub const SCHEMA_VERSION: i64 = 104;

mod models;
pub use models::{
    Annotation, Book, BookShelfFlag, Bookmark, Dictionary, ImportedAnnotation, LookupHistoryEntry,
    LookupResponse, LookupResult, NewAnnotation, NewBook, NewBookmark, Progress, Project,
    ProjectNode, SettingsPayload, TrashedBook,
};
mod schema;
#[cfg(test)]
pub(crate) use schema::migrate;
pub use schema::{open, schema_version, with_transaction};
mod books;
pub use books::{
    attach_book_to_project, book_is_trashed, cover_name, delete_book, delete_project,
    ensure_book_project, ensure_folder_node, ensure_project, file_name, find_by_hash,
    folder_node_id, get_book, get_progress, get_project, insert_book, list_books,
    list_project_nodes, list_projects, list_trashed_books, require_active_book,
    restore_trashed_book, save_progress, set_book_shelf_flag, set_cover_name, touch_opened,
    trash_book, trash_project_books, update_book,
};
mod saved_passages;
#[cfg(feature = "cloud")]
pub use books::{list_cloud_sources, upsert_cloud_source, CloudBookSource};
pub use saved_passages::{
    list_saved_passages, remove_saved_passage, save_passage, NewSavedPassage, SavedPassage,
};
mod annotations;
pub use annotations::{
    delete_annotation, delete_bookmark, insert_annotation, insert_bookmark,
    insert_imported_annotation, list_annotations, list_annotations_for_export, list_bookmarks,
    rename_bookmark, update_annotation,
};
mod chunks;
pub use chunks::{
    chapter_signature, chunk_context, chunk_index_status, chunk_signature, chunks_by_ids,
    get_chapter_text, list_chapters, list_chunk_anchors, replace_chapters, replace_chunks,
    search_chapters, search_chunks_fts, search_chunks_vector, upsert_chunk_vectors, Chapter,
    ChapterSearchHit, ChunkAnchor, ChunkContext, ChunkHit, ChunkIndexStatus, ChunkRecord,
    ChunkVectorInput, NewChapter, NewChunk,
};
#[cfg(feature = "local-infer")]
pub use chunks::{clear_chunk_vectors, count_chunk_embedding_queue, list_chunk_embedding_queue};
pub(crate) use chunks::{index_query, index_text};
mod wiki;
pub use wiki::{
    list_wiki_pages, mark_wiki_stale, upsert_wiki_page, wiki_page, NewWikiPage, WikiPage,
};
mod compile;
pub use compile::{
    compile_events, compile_job, create_compile_job, list_compile_jobs,
    pause_interrupted_compile_jobs, update_compile_job, CompileEvent, CompileJob, CompileJobUpdate,
    NewCompileJob,
};
mod checkpoints;
pub use checkpoints::{
    checkpoint_delete_thread, checkpoint_get, checkpoint_latest, checkpoint_list,
    checkpoint_list_writes, checkpoint_put, checkpoint_put_write, CheckpointRecord,
    CheckpointWriteRecord, NewCheckpoint, NewCheckpointWrite,
};
mod knowledge;
pub use knowledge::{
    compile_publish, compile_unit_clear, compile_unit_read, compile_unit_write, list_concept_cards,
    list_cross_book_concept_cards, list_entities, list_merged_entities, undo_entity_merge,
    upsert_concept_cards, upsert_entities, upsert_relations, CompilePublishInput, ConceptCard,
    CrossBookConceptCard, EntitySummary, MergedEntitySummary, NewConceptCard, NewEntityRecord,
    NewRelationRecord,
};
mod assistant;
pub use assistant::{
    append_assistant_message, archive_stale_assistant_memories, delete_assistant_memory,
    ensure_assistant_session, get_assistant_episode, get_assistant_session_mode_state,
    list_assistant_memories, list_assistant_messages, list_deleted_assistant_memories,
    set_assistant_session_mode_state, touch_assistant_memories, upsert_assistant_episode,
    upsert_assistant_memory, AssistantEpisode, AssistantMemory, AssistantMessage, AssistantSession,
    NewAssistantMessage, UpsertAssistantEpisode, UpsertAssistantMemory,
};
mod search;
pub use search::{
    rebuild_search_index, search_index_health, search_library, LibrarySearchHit, SearchIndexHealth,
};
mod settings;
#[cfg(all(test, feature = "desktop-cli"))]
pub(crate) use settings::cli_names;
pub use settings::{
    delete_setting, get_settings, set_reader_settings_scope, set_setting, ReaderSettingsOverride,
};
mod dictionaries;
#[cfg(feature = "ai")]
pub use dictionaries::install_downloaded_dictionary;
pub use dictionaries::{
    clear_lookup_history, delete_dictionary, get_dictionary, insert_user_dictionary,
    list_dictionaries, list_lookup_history, record_lookup, remove_missing_builtins,
    set_dictionary_priority, upsert_builtin_dictionary,
};
#[cfg(any(feature = "ai", test))]
mod budget;
mod time;
#[cfg(feature = "ai")]
pub use budget::{
    ai_budget_release, ai_budget_reserve, ai_budget_settle, ai_ledger_usage, list_ai_ledger,
    record_ai_ledger, AiLedgerEntry, AiUsageSummary, BudgetReservation, BudgetReserveInput,
    NewAiLedgerEntry,
};

#[cfg(test)]
mod tests;
