import { readFile, readdir, stat } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const destination = String.raw`<[^>\n]+>|(?:\\.|[^\s()<>]|\([^()\n]*\))+`
const inlineLink = new RegExp(
  String.raw`(?<!\\)\[([^\]]*)\]\(\s*(${destination})(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)`,
  'g',
)
const referenceLink = new RegExp(String.raw`^ {0,3}\[[^\]]+\]:\s*(${destination})`)

function parseMarkdown(markdown) {
  const anchors = new Set()
  const links = []
  let openFence

  for (const [index, line] of markdown.split(/\r?\n/).entries()) {
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (openFence) {
      if (fence && fence[1][0] === openFence[0] && fence[1].length >= openFence.length && !fence[2].trim()) {
        openFence = undefined
      }
      continue
    }
    if (fence) {
      openFence = fence[1]
      continue
    }

    const heading = line.match(/^ {0,3}#{1,6}[ \t]+(.+?)\s*#*\s*$/)
    if (heading) {
      const slug = heading[1].replace(inlineLink, '$1').replace(/<[^>]+>/g, '')
        .trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\-\s]/gu, '').replace(/\s/g, '-')
      if (slug) {
        let anchor = slug
        for (let suffix = 1; anchors.has(anchor); suffix += 1) anchor = `${slug}-${suffix}`
        anchors.add(anchor)
      }
    }

    const prose = line.replace(/(`+).*?\1(?!`)/g, (code) => ' '.repeat(code.length))
    for (const match of prose.matchAll(inlineLink)) links.push({ href: match[2], line: index + 1 })
    const reference = prose.match(referenceLink)
    if (reference) links.push({ href: reference[1], line: index + 1 })
  }

  return { anchors, links }
}

const docEntries = await readdir(join(root, 'Doc'), { recursive: true, withFileTypes: true })
const documents = [
  join(root, 'AGENTS.md'),
  ...docEntries.filter((entry) => entry.isFile() && extname(entry.name) === '.md')
    .map((entry) => join(entry.parentPath, entry.name)).sort(),
]
const readme = join(root, 'README.md')
if (await stat(readme, { throwIfNoEntry: false })) documents.push(readme)

const parsed = new Map(await Promise.all(documents.map(async (file) =>
  [file, parseMarkdown(await readFile(file, 'utf8'))],
)))
const failures = []
let checkedLinks = 0

for (const file of documents) {
  for (const link of parsed.get(file).links) {
    const href = link.href.replace(/^<|>$/g, '').replace(/\\([ ()])/g, '$1')
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) continue
    checkedLinks += 1

    try {
      const hash = href.indexOf('#')
      const pathname = decodeURIComponent((hash === -1 ? href : href.slice(0, hash)).split('?')[0])
      const fragment = hash === -1 ? '' : decodeURIComponent(href.slice(hash + 1))
      const target = pathname.startsWith('/') ? resolve(root, `.${pathname}`)
        : pathname ? resolve(dirname(file), pathname) : file
      const targetInfo = await stat(target, { throwIfNoEntry: false })
      if (!targetInfo) throw new Error('目标不存在')

      if (fragment && targetInfo.isFile() && extname(target) === '.md') {
        if (!parsed.has(target)) parsed.set(target, parseMarkdown(await readFile(target, 'utf8')))
        if (!parsed.get(target).anchors.has(fragment)) throw new Error('标题锚点不存在')
      }
    } catch (error) {
      failures.push(`${relative(root, file)}:${link.line} ${link.href} · ${error.message}`)
    }
  }
}

if (failures.length) {
  for (const failure of failures) console.error(failure)
  process.exitCode = 1
} else {
  console.log(`文档检查通过，共检查 ${documents.length} 份文档、${checkedLinks} 个本地链接。`)
}
