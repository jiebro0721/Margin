import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { encodeProject, newProject, textAnchor } from '../src/core/project.ts'

function manuscript(index: number) {
  const source = '\\documentclass{article}\n\\begin{document}\nIntroduction.\n\\input{chapter}\n\\end{document}'
  const project = newProject(`${index} · 多文件工程的排版与校对记录 · 审阅与修订版本 · Supplementary Material`, {
    kind: 'manuscript', source,
    tex: {entry: 'long-manuscript-entry-name-for-the-layout-regression-test.tex', engine: 'pdflatex',
      files: [{path: 'chapter.tex', text: '\\section{Methods}\nChapter text.'}]},
  })
  const start = source.indexOf('Introduction')
  project.comments.push({id: 'review', anchor: textAnchor(source, start, start + 'Introduction'.length),
    text: '请核对章节标题。', replies: [], created: Date.now(), resolved: false})
  return encodeProject(project)
}

async function checkLayout(page: Page, width: number, height: number) {
  // Check before any click can scroll a clipped control into view.
  await expect.poll(() => page.evaluate(([width, height]) => {
    const issues: string[] = []
    if (innerWidth !== width || innerHeight !== height) issues.push(`viewport ${innerWidth}×${innerHeight}`)
    const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
    for (const selector of ['#root','.app-shell','.topbar','.work-area','.format-bar','.project-bar','.surfaces','.panel-comments','.statusbar']) {
      const el = document.querySelector<HTMLElement>(selector)!
      const r = el.getBoundingClientRect()
      if (el.scrollWidth > el.clientWidth + 1 || r.left < -1 || r.right > width + 1 || r.bottom > height + 1)
        issues.push(`${selector} x=${r.left}..${r.right}, bottom=${r.bottom}, width=${el.clientWidth}/${el.scrollWidth}`)
    }
    const tabs = rect('.tab-list'), selected = rect('.doc-tab.current'), panel = rect('.panel-comments')
    if (selected.left < tabs.left - 1 || selected.right > tabs.right + 1) issues.push('active tab clipped')
    if (rect('.editor-area').right > panel.left + 1) issues.push('comments overlap editor')
    const controls = '.header-actions button,.doc-tab.current button,.format-bar button,.zoom button,.inspector-heading button,.review-filter button,.reply-button,.surfaces>.source-editor,.paper-viewport'
    for (const el of document.querySelectorAll(controls)) {
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      if (!r.width || !r.height || !el.contains(hit)) issues.push(`obscured ${el.getAttribute('aria-label') || el.className}`)
    }
    return issues
  }, [width, height]), {message: `split editor at ${width}×${height}`}).toEqual([])
}

test('long tabs keep the split editor, comments and status controls reachable after resize', async ({}, info) => {
  const profile = info.outputPath('profile'), env = {...process.env} as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  await mkdir(profile, {recursive: true})
  const executablePath = env.MARGIN_EXECUTABLE || undefined
  const args = [`--user-data-dir=${profile}`]
  if (!executablePath) args.push('.')
  const app = await electron.launch({executablePath, args, env})
  try {
    const page = await app.firstWindow()
    // Exercise a short content area even on systems with tall native title bars.
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setMinimumSize(900, 560))
    const tabs = page.getByRole('tab')
    await expect(tabs).toHaveCount(1)
    for (let i = 1; i <= 7; i++) {
      const file = info.outputPath(`project-${i}.margin`)
      await writeFile(file, manuscript(i))
      await app.evaluate(({dialog}, path) => {dialog.showOpenDialog = async () => ({canceled:false, filePaths:[path]})}, file)
      await page.getByRole('button', {name:'打开或导入 (Ctrl+O)'}).click()
      await expect(tabs).toHaveCount(i + 1)
    }
    await page.getByRole('button', {name:'并排', exact:true}).click()
    if (!await page.locator('.panel-comments').count()) await page.locator('.comments-toggle').click()
    await expect(page.locator('.panel-comments .thread')).toBeVisible()
    await expect(page.locator('.mode-switch button')).toHaveCount(4)
    await expect(page.locator('.mode-split .cm-content')).toBeVisible()
    await expect(page.locator('.mode-split .paper-sheet').first()).toBeVisible()
    for (const [width, height] of [[1590,890],[1024,576],[920,640],[1590,890]]) {
      await app.evaluate(({BrowserWindow}, [w,h]) => BrowserWindow.getAllWindows()[0].setContentSize(w,h), [width,height])
      await checkLayout(page, width, height)
    }
  } finally {await app.close()}
})
