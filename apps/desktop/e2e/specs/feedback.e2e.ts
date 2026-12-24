/**
 * First-launch diagnostics consent modal and 设置 › 关于 manual feedback /
 * passive diagnostics toggles & pending crash review, checked in light and dark themes.
 */
import { describe, expect, it } from 'vitest'
import { useApp } from '../support/app'
import { expectVisualRules } from '../support/visual'

describe('feedback and first-launch diagnostics consent', () => {
  const app = useApp()

  it('asks for consent on first launch with switches defaulted on in the dialog, lets user turn items off, and saves', async () => {
    const page = await app.open({
      route: '/studio',
      theme: 'light',
      settings: { diagnosticsConsentAsked: false },
    })

    const dialog = page.getByRole('dialog', { name: '帮助我们改进 MossStudio' })
    await dialog.waitFor()
    await expectVisualRules(page, 'consent-modal · light')
    await expect.poll(() => dialog.getByText(/你的反馈对我们非常重要/).isVisible()).toBe(true)
    await expect.poll(() => dialog.getByText(/绝不包含提示词、图片、文件路径/).isVisible()).toBe(true)
    await expect.poll(() => dialog.getByText(/设置 › 关于/).isVisible()).toBe(true)

    const captureSwitch = dialog.getByRole('switch', { name: '本地故障捕获' })
    const autoSendSwitch = dialog.getByRole('switch', { name: '自动发送匿名故障摘要' })
    const usageSwitch = dialog.getByRole('switch', { name: '匿名使用统计' })
    const agentReportSwitch = dialog.getByRole('switch', { name: '助手与 MCP 主动汇报问题' })
    expect(await captureSwitch.getAttribute('aria-checked')).toBe('true')
    expect(await autoSendSwitch.getAttribute('aria-checked')).toBe('true')
    expect(await usageSwitch.getAttribute('aria-checked')).toBe('true')
    expect(await agentReportSwitch.getAttribute('aria-checked')).toBe('true')

    // User manually turns off usage stats before confirming, keeping agent reporting on.
    await usageSwitch.click()
    expect(await usageSwitch.getAttribute('aria-checked')).toBe('false')
    expect(await agentReportSwitch.getAttribute('aria-checked')).toBe('true')
    await dialog.getByRole('button', { name: '确认并继续' }).click()
    await expect.poll(() => dialog.count()).toBe(0)

    await expect
      .poll(() => app.calls('settings:update').then((calls) => calls.at(-1)))
      .toEqual({
        diagnosticsConsentAsked: true,
        diagnosticsCaptureEnabled: true,
        diagnosticsAutoSendEnabled: true,
        usageStatsEnabled: false,
        agentProblemReportEnabled: true,
      })
  })

  it('allows declining everything from the first-launch consent dialog', async () => {
    const page = await app.open({
      route: '/studio',
      theme: 'dark',
      settings: { diagnosticsConsentAsked: false },
    })
    const dialog = page.getByRole('dialog', { name: '帮助我们改进 MossStudio' })
    await dialog.waitFor()
    await expectVisualRules(page, 'consent-modal · dark')
    await dialog.getByRole('button', { name: '全部关闭' }).click()
    await expect.poll(() => dialog.count()).toBe(0)
    await expect
      .poll(() => app.calls('settings:update').then((calls) => calls.at(-1)))
      .toEqual({
        diagnosticsConsentAsked: true,
        diagnosticsCaptureEnabled: false,
        diagnosticsAutoSendEnabled: false,
        usageStatsEnabled: false,
        agentProblemReportEnabled: false,
      })
  })

  it('supports diagnostics toggles, pending crash review, UTF-8 limit without cutting text, preview invalidation, and submit in 设置 › 关于', async () => {
    const page = await app.open({
      route: '/settings/about',
      theme: 'light',
      defer: true,
      settings: {
        diagnosticsConsentAsked: true,
        diagnosticsCaptureEnabled: true,
        diagnosticsAutoSendEnabled: false,
        usageStatsEnabled: false,
      },
    })
    await page.evaluate(() => {
      window.__mock.state.feedback = {
        configured: true,
        endpointHost: 'shitfind.com',
        usageConfigured: true,
        lastFailureLabel: '出图请求提交失败',
        pendingCrash: {
          id: 'crash-evt-1',
          source: 'crash',
          label: '上次异常退出恢复（RangeError）',
          createdAt: '2026-11-01T00:00:00.000Z',
          repeatCount: 1,
          payload: {
            event_id: '01990000-0000-4000-8000-000000000010',
            type: 'crash',
            error: { kind: 'RangeError', summary: 'Unhandled uncaughtException: RangeError', is_crash_recovery: true },
          },
          previewJson: '{\n  "type": "crash",\n  "error": { "is_crash_recovery": true }\n}',
          byteLength: 62,
        },
        pendingPassive: [],
      }
    })
    await app.start()

    // Pending crash report preview & explicit user confirmation send.
    const pendingCard = page.locator('[data-pending-feedback="crash-evt-1"]')
    await pendingCard.waitFor()
    await expectVisualRules(page, 'settings-about-feedback · light')
    await pendingCard.getByRole('button', { name: '确认发送' }).click()
    await expect.poll(() => app.calls('feedback:send-pending').then((calls) => calls.at(-1))).toEqual({ id: 'crash-evt-1' })
    await expect.poll(() => pendingCard.count()).toBe(0)

    // Manual feedback form: > 8192 UTF-8 bytes explains limit without cutting text.
    const form = page.locator('[data-feedback-form]')
    const textarea = form.getByLabel('描述你的问题或建议')
    const submitBtn = form.getByRole('button', { name: '确认发送' })
    const previewBtn = form.getByRole('button', { name: '预览将发送的内容' })
    expect(await submitBtn.isDisabled()).toBe(true)

    const tooLong = '测'.repeat(3000)
    await textarea.fill(tooLong)
    await expect.poll(() => form.getByText(/正文超出 8192 字节上限/).isVisible()).toBe(true)
    expect(await textarea.inputValue()).toBe(tooLong)
    expect(await previewBtn.isDisabled()).toBe(true)

    // Valid draft: preview, then edit invalidates preview, then opt-in coarse system and submit.
    await textarea.fill('导出大量作品时界面有点卡顿')
    await previewBtn.click()
    const previewBox = form.locator('[data-feedback-preview]')
    await previewBox.waitFor()
    expect(await previewBox.textContent()).not.toContain('"system"')
    expect(await submitBtn.isDisabled()).toBe(false)

    // Edit invalidates preview and disables submit again.
    await form.getByRole('switch', { name: '附带粗粒度系统与版本信息' }).click()
    await expect.poll(() => previewBox.count()).toBe(0)
    expect(await submitBtn.isDisabled()).toBe(true)

    await previewBtn.click()
    await previewBox.waitFor()
    expect(await previewBox.textContent()).toContain('"system"')
    await submitBtn.click()
    await expect.poll(() => form.getByText(/反馈已收到/).isVisible()).toBe(true)

    // Independent 4th switch: enabling 助手与 MCP 主动汇报问题 persists on its own,
    // and turning off 本地故障捕获 turns off 自动发送匿名故障摘要 without disabling agent reporting.
    const agentSwitch = page.getByRole('switch', { name: '助手与 MCP 主动汇报问题' })
    expect(await agentSwitch.getAttribute('aria-checked')).toBe('false')
    await agentSwitch.click()
    await expect
      .poll(() => app.calls('settings:update').then((calls) => calls.at(-1)))
      .toEqual({ diagnosticsConsentAsked: true, agentProblemReportEnabled: true })
    expect(await agentSwitch.getAttribute('aria-checked')).toBe('true')

    await page.getByRole('switch', { name: '本地故障捕获' }).click()
    await expect
      .poll(() => app.calls('settings:update').then((calls) => calls.at(-1)))
      .toMatchObject({ diagnosticsCaptureEnabled: false, diagnosticsAutoSendEnabled: false })
    expect(await agentSwitch.getAttribute('aria-checked')).toBe('true')
  })

  it('passes visual audit on 设置 › 关于 feedback form in dark theme', async () => {
    const page = await app.open({ route: '/settings/about', theme: 'dark' })
    await page.locator('[data-feedback-form]').waitFor()
    await expectVisualRules(page, 'settings-about-feedback · dark')
  })
})
