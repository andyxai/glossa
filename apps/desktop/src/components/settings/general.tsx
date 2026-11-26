import { createContext } from 'react'

/**
 * 「通用」分区已按设计标准 §3.3 拆分为 外观（appearance.tsx）、
 * 数据与同步（data-sync.tsx）与 关于（about.tsx）三个分区。
 * 本文件只保留备份动作上下文：App.tsx 与 Library.tsx 仍从这里注入/引用。
 */
export type BackupAction = 'create' | 'restore'
export const BackupSettingsContext = createContext<((action: BackupAction) => void) | null>(null)
