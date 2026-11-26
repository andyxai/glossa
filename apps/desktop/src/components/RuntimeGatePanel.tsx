/**
 * 开发构建专用的 AI 运行时门控面板（M0）。
 *
 * 正式 UI 不注册；只在 `import.meta.env.DEV` 时由 settings/sections 挂到设置页。
 * 第一阶段在写工具审批处停住，关掉应用重开后跑第二阶段，才是真正的杀进程恢复验证；
 * 同一进程连续跑只能证明检查点读写与 Command 恢复，不能证明冷启动恢复。
 */
import { useEffect, useState } from 'react'
import { isDesktop } from '../lib/api'
import { createCheckpointStore } from '../lib/checkpoint-store'
import {
  GATE_THREAD,
  runGateSelfTest,
  runGateStageOne,
  runGateStageTwo,
  type GateCheck,
  type GateStageResult,
} from '../services/ai/runtime-gate'
import { loadCompileRuntime, saveCompileRuntime } from '../services/ai/settings.ts'
import { PanelHeader } from './ui'

const formatMs = (value: number) => `${value.toFixed(1)}ms`

export function RuntimeGatePanel() {
  const [busy, setBusy] = useState(false)
  const [checks, setChecks] = useState<GateCheck[]>([])
  const [pending, setPending] = useState<GateStageResult['pending']>(null)
  const [error, setError] = useState('')
  const [compileRuntime, setCompileRuntime] = useState<'legacy' | 'graph'>('legacy')

  useEffect(() => {
    void loadCompileRuntime().then(setCompileRuntime)
  }, [])

  const changeCompileRuntime = (next: 'legacy' | 'graph') => {
    setCompileRuntime(next)
    void saveCompileRuntime(next)
  }

  const run = async (action: () => Promise<GateCheck[]>) => {
    setBusy(true)
    setError('')
    try {
      setChecks(await action())
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  const selfTest = () =>
    run(async () => {
      setPending(null)
      return runGateSelfTest()
    })

  const stageOne = () =>
    run(async () => {
      const result = await runGateStageOne(createCheckpointStore())
      setPending(result.pending)
      return result.checks
    })

  const stageTwo = (outcome: 'allowed-once' | 'rejected') =>
    run(async () => {
      const result = await runGateStageTwo(createCheckpointStore(), GATE_THREAD, outcome)
      setPending(null)
      return result.checks
    })

  return (
    <div className="settings-ai-block">
      <PanelHeader title="运行时门控" />
      <p className="settings-ai-note">
        {isDesktop()
          ? '桌面壳：检查点写入项目 SQLite。第一阶段停住后关闭应用重开，再点第二阶段，才能验证杀进程恢复。'
          : '当前不是桌面壳：检查点只存在内存里，只能验证图与事件，不能验证持久化恢复。'}
      </p>
      <p className="settings-ai-note">
        线程：<code>{GATE_THREAD}</code>
        {pending ? `　待审批：${pending.name}（${pending.summary}）` : ''}
      </p>
      <p className="settings-ai-note">
        编译运行时：
        <select
          value={compileRuntime}
          onChange={(event) => changeCompileRuntime(event.target.value as 'legacy' | 'graph')}
        >
          <option value="legacy">legacy（旧流水线）</option>
          <option value="graph">graph（LangGraph 编译图）</option>
        </select>
      </p>
      <div className="ai-actions">
        <button
          type="button"
          className="dialog-button"
          disabled={busy}
          onClick={() => void selfTest()}
        >
          内存自检
        </button>
        <button
          type="button"
          className="dialog-button primary"
          disabled={busy}
          onClick={() => void stageOne()}
        >
          第一阶段：跑到审批
        </button>
        <button
          type="button"
          className="dialog-button"
          disabled={busy}
          onClick={() => void stageTwo('allowed-once')}
        >
          第二阶段：允许
        </button>
        <button
          type="button"
          className="dialog-button"
          disabled={busy}
          onClick={() => void stageTwo('rejected')}
        >
          第二阶段：拒绝
        </button>
      </div>
      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
      {checks.length > 0 && (
        <table className="settings-ai-note" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>检查</th>
              <th style={{ textAlign: 'left' }}>结果</th>
              <th style={{ textAlign: 'left' }}>说明</th>
              <th style={{ textAlign: 'right' }}>耗时</th>
            </tr>
          </thead>
          <tbody>
            {checks.map((item) => (
              <tr key={item.id}>
                <td>{item.label}</td>
                <td>{item.ok ? '通过' : '失败'}</td>
                <td>{item.detail}</td>
                <td style={{ textAlign: 'right' }}>{formatMs(item.ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
