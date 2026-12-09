import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import process from 'node:process'
import {unified} from '../index.js'

const batchSize = Number(process.env.BATCH_SIZE || 2000)
const rounds = Number(process.env.BATCH_ROUNDS || 2)
const limitMs = Number(process.env.BATCH_LIMIT_MS || 1000)
const limitRssMb = Number(process.env.BATCH_RSS_LIMIT_MB || 80)
const ruleOrder = [
  'normalize',
  'numbering',
  'boundary-check',
  'spacing',
  'finalize'
]

const source = [
  '第一段：出稿机器人在批量任务中保持段落边界，空白与结尾换行都不能变化。',
  '',
  '第二段：中间两段曾在大批量连跑时被错误合并，单独运行却无法复现，这里保留  两个空格。',
  '',
  '第三段：修复必须保持规则顺序、调用次数和错误停止位置完全一致。',
  ''
].join('\n')

function parseManuscript(document) {
  return {
    type: 'root',
    children: document.split(/\n{2,}/).map((value) => ({
      type: 'paragraph',
      children: [{type: 'text', value}]
    }))
  }
}

function compileManuscript(tree) {
  return tree.children
    .map((paragraph) =>
      paragraph.children
        .map((node) =>
          'value' in node && typeof node.value === 'string' ? node.value : ''
        )
        .join('')
    )
    .join('\n\n')
}

const counters = Object.fromEntries(ruleOrder.map((name) => [name, 0]))
const events = []

function countingPlugin(name, options = {}) {
  return function () {
    return function (tree) {
      counters[name]++
      events.push(name)

      if (
        options.expectedParagraphs !== undefined &&
        tree.children.length !== options.expectedParagraphs
      ) {
        throw new Error(
          `${name}: expected ${options.expectedParagraphs} paragraphs, got ${tree.children.length}`
        )
      }

      return tree
    }
  }
}

const processor = unified()
  .use(function () {
    this.parser = parseManuscript
  })
  .use(function () {
    this.compiler = compileManuscript
  })
  .use(countingPlugin('normalize'))
  .use(countingPlugin('numbering'))
  .use(countingPlugin('boundary-check', {expectedParagraphs: 3}))
  .use(countingPlugin('spacing'))
  .use(countingPlugin('finalize'))

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

const roundHashes = []
const roundMs = []
let peakRssBytes = process.memoryUsage().rss

for (let round = 0; round < rounds; round++) {
  const started = performance.now()
  const files = processor.processBatchSync(
    Array.from({length: batchSize}, () => source)
  )
  const processingMs = performance.now() - started

  const hashes = []
  for (let index = 0; index < batchSize; index++) {
    const output = String(files[index])
    assert.equal(output, source)
    hashes[index] = digest(output)
  }

  roundHashes.push(hashes)
  roundMs.push(processingMs)
  peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss)
  console.log(
    `round ${round + 1}/${rounds}: processing ${processingMs.toFixed(2)} ms`
  )
}

for (let round = 1; round < rounds; round++) {
  assert.deepEqual(roundHashes[round], roundHashes[0])
}

const expectedCalls = batchSize * rounds * ruleOrder.length
const actualCalls = Object.values(counters).reduce(
  (total, count) => total + count,
  0
)
assert.equal(actualCalls, expectedCalls)
assert.deepEqual(events.slice(0, ruleOrder.length), ruleOrder)

const rssMb = peakRssBytes / 1_048_576
const totalMs = roundMs.reduce((total, ms) => total + ms, 0)
const result = {
  batchSize,
  rounds,
  roundMs: roundMs.map((ms) => Number(ms.toFixed(2))),
  totalMs: Number(totalMs.toFixed(2)),
  identical: true,
  ruleCalls: actualCalls,
  ruleOrder,
  peakRssMb: Number(rssMb.toFixed(1)),
  outputSha256: roundHashes[0][0]
}

console.log(JSON.stringify(result, null, 2))

if (roundMs.some((ms) => ms > limitMs)) {
  console.error(`BATCH_BENCHMARK_FAIL: a round exceeded ${limitMs} ms`)
  process.exitCode = 1
}

if (rssMb > limitRssMb) {
  console.error(
    `BATCH_BENCHMARK_FAIL: peak RSS ${rssMb.toFixed(1)} MB exceeded ${limitRssMb} MB`
  )
  process.exitCode = 1
}
