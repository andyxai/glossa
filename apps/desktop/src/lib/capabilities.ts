/**
 * 平台能力表：决定入口「渲染与否」。口径见 docs/project/MOBILE_ADAPTATION.md §2.2。
 *
 * 与「当前是否可用」分开：离线、未配 API Key、未导入知识包属于置灰，不在这里表达。
 * 渲染判断用 !isMobileShell()，浏览器预览保留全部入口便于走查；
 * 真正执行的守卫用 isDesktopShell()，只放行桌面壳。
 */
import { platformProfile } from './platform-profile.ts'

export interface PlatformCapabilities {
  /** 学习域：复习、测验、费曼、苏格拉底、校准、学习项目。 */
  learning: boolean
  /** 知识编译：整书 / 按章 / 领域，含编译进度与后台编译。 */
  knowledgeCompile: boolean
  /** 概念图谱 2D 与 3D。 */
  conceptGraph: boolean
  /** 知识写操作：新建 / 编辑 / 删除领域、导出领域包。导入不在此列。 */
  knowledgeWrite: boolean
  /** 全文翻译。划词与按章翻译不受影响。 */
  fullBookTranslation: boolean
  /** 云盘分享链接导入。 */
  cloudImport: boolean
  /** 观测面板：运行 trace 与检索评测。 */
  observability: boolean
  /** 本地模型：Ollama 安装引导、本机模型下载与向量检索。 */
  localModel: boolean
}

export const platformCapabilities = (): PlatformCapabilities => {
  const profile = platformProfile()
  return {
    ...profile.capabilities,
    localModel: profile.aiSources.includes('local'),
  }
}
