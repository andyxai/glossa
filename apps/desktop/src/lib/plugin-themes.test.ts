import assert from 'node:assert/strict'
import test from 'node:test'
import { contributions } from '@glossa/core'
import { isDarkTheme, paletteOf, PALETTES } from './reading-settings.ts'
import { pluginTheme, pluginThemes } from './plugin-themes.ts'

const palette = {
  bg: '#101418',
  surface: '#161c22',
  ink: '#e6eef5',
  inkMuted: '#93a3b2',
  line: 'rgba(230, 238, 245, 0.14)',
  accent: '#5aa9e6',
}

const contribute = (
  id: string,
  value: unknown,
  pluginId = 'test.theme',
  enabled = true,
): { dispose(): void } => contributions.register(pluginId, 'themes', { id, value }, enabled)

test('合法主题进入列表，内置 id 与非法 id 被忽略', () => {
  const ok = contribute('ocean.night', { id: 'ocean.night', name: '深海', dark: true, palette })
  const conflict = contribute('light', { id: 'light', name: '覆盖纸白', palette })
  const badId = contribute('Bad Id', { id: 'Bad Id', name: '非法', palette })
  try {
    const ids = pluginThemes().map((theme) => theme.id)
    assert.ok(ids.includes('ocean.night'))
    assert.ok(!ids.includes('light'))
    assert.ok(!ids.includes('Bad Id'))
    assert.equal(pluginTheme('ocean.night')?.name, '深海')
  } finally {
    ok.dispose()
    conflict.dispose()
    badId.dispose()
  }
})

test('白名单外 token 与危险颜色被丢弃，缺必需 token 不上架', () => {
  const ok = contribute('test.theme.safe', {
    name: '安全',
    palette: {
      ...palette,
      contentBg: '#101418',
      surface2: 'url(https://example.com/x.png)',
      evil: '#fff',
      inkFaint: 'expression(alert(1))',
    },
  })
  const missing = contribute('test.theme.missing', {
    name: '缺色',
    palette: { bg: '#fff', surface: '#fff' },
  })
  try {
    const theme = pluginTheme('test.theme.safe')
    assert.ok(theme)
    assert.equal(theme.palette.contentBg, '#101418')
    assert.equal(theme.palette.surface2, undefined)
    assert.equal(theme.palette.inkFaint, undefined)
    assert.equal((theme.palette as Record<string, string>).evil, undefined)
    assert.equal(pluginTheme('test.theme.missing'), undefined)
  } finally {
    ok.dispose()
    missing.dispose()
  }
})

test('停用的贡献不进入列表', () => {
  const disabled = contribute('test.theme.off', { name: '关闭', palette }, 'test.theme', false)
  try {
    assert.equal(pluginTheme('test.theme.off'), undefined)
  } finally {
    disabled.dispose()
  }
})

test('插件配色叠加在内置底色上，深色主题继承夜间调色板', () => {
  const light = contribute('test.theme.day', {
    name: '日间',
    palette: { ...palette, bg: '#ffffff', ink: '#111111' },
  })
  const dark = contribute('test.theme.night', {
    name: '夜间',
    dark: true,
    palette: { ...palette, bg: '#000000', ink: '#fafafa' },
  })
  try {
    const day = paletteOf('test.theme.day')
    assert.equal(day.bg, '#ffffff')
    assert.equal(day.warm, PALETTES.light.warm)
    assert.equal(isDarkTheme('test.theme.day'), false)

    const night = paletteOf('test.theme.night')
    assert.equal(night.bg, '#000000')
    assert.equal(night.ink, '#fafafa')
    assert.equal(night.warm, PALETTES.dark.warm)
    assert.equal(isDarkTheme('test.theme.night'), true)
    assert.equal(paletteOf('missing.theme'), PALETTES.light)
  } finally {
    light.dispose()
    dark.dispose()
  }
})
