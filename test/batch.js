/**
 * @import {Node, Parent} from 'unist'
 * @import {Plugin} from 'unified'
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {unified} from 'unified'

const ruleOrder = [
  'normalize',
  'numbering',
  'boundary-check',
  'spacing',
  'finalize'
]

const manuscript = [
  '第一段：出稿机器人在批量任务中保持段落边界，空白与结尾换行都不能变化。',
  '',
  '第二段：中间两段曾在大批量连跑时被错误合并，单独运行却无法复现，这里保留  两个空格。',
  '',
  '第三段：修复必须保持规则顺序、调用次数和错误停止位置完全一致。',
  ''
].join('\n')

const brokenManuscript = manuscript.replace(
  '第三段：',
  '新增的第四段：错误探针会在边界规则处停止。\n\n第三段：'
)

/**
 * @typedef {Object} BatchState
 * @property {Record<string, number>} calls
 * @property {Array<string>} events
 */

/**
 * @param {string} document
 * @returns {Parent}
 */
function parseManuscript(document) {
  return {
    type: 'root',
    children: document.split(/\n{2,}/).map((value) => ({
      type: 'paragraph',
      children: [{type: 'text', value}]
    }))
  }
}

/**
 * @param {Node} tree
 * @returns {string}
 */
function compileManuscript(tree) {
  return /** @type {Parent} */ (tree).children
    .map((paragraph) =>
      /** @type {Parent} */ (paragraph).children
        .map((node) =>
          'value' in node && typeof node.value === 'string' ? node.value : ''
        )
        .join('')
    )
    .join('\n\n')
}

/**
 * @returns {BatchState}
 */
function createState() {
  return {
    calls: Object.fromEntries(ruleOrder.map((name) => [name, 0])),
    events: []
  }
}

/**
 * @param {string} name
 * @param {BatchState} state
 * @param {{expectedParagraphs?: number}} [options]
 * @returns {Plugin<[], Node, Node>}
 */
function countingPlugin(name, state, options = {}) {
  return function () {
    return function (tree) {
      const parent = /** @type {Parent} */ (tree)
      state.calls[name]++
      state.events.push(name)

      if (
        options.expectedParagraphs !== undefined &&
        parent.children.length !== options.expectedParagraphs
      ) {
        throw new Error(
          `${name}: expected ${options.expectedParagraphs} paragraphs, got ${parent.children.length}`
        )
      }

      return tree
    }
  }
}

// `this` in JS is buggy in TS.
/**
 * @type {Plugin<[], string, Node>}
 */
function manuscriptParser() {
  this.parser = parseManuscript
}

// `this` in JS is buggy in TS.
/**
 * @type {Plugin<[], Node, string>}
 */
function manuscriptCompiler() {
  this.compiler = compileManuscript
}

/**
 * @param {BatchState} state
 */
function createProcessor(state) {
  return unified()
    .use(manuscriptParser)
    .use(manuscriptCompiler)
    .use(countingPlugin('normalize', state))
    .use(countingPlugin('numbering', state))
    .use(countingPlugin('boundary-check', state, {expectedParagraphs: 3}))
    .use(countingPlugin('spacing', state))
    .use(countingPlugin('finalize', state))
}

test('`processBatchSync` repeats the same byte-for-byte output across batches', function () {
  const state = createState()
  const processor = createProcessor(state)
  const files = [manuscript, manuscript, manuscript]

  const firstBatch = processor.processBatchSync(files)
  const firstOutputs = firstBatch.map(String)

  assert.deepEqual(firstOutputs, [manuscript, manuscript, manuscript])
  assert.equal(firstOutputs[0].split('\n\n').length, 3)
  assert.equal(firstOutputs[0].endsWith('\n'), true)
  assert.match(firstOutputs[0], /保留 {2}两个空格/)
  assert.deepEqual(state.calls, {
    normalize: 3,
    numbering: 3,
    'boundary-check': 3,
    spacing: 3,
    finalize: 3
  })
  assert.deepEqual(state.events.slice(0, ruleOrder.length), ruleOrder)

  const secondBatch = processor.processBatchSync(files)
  const secondOutputs = secondBatch.map(String)

  assert.deepEqual(secondOutputs, firstOutputs)
  assert.deepEqual(state.calls, {
    normalize: 6,
    numbering: 6,
    'boundary-check': 6,
    spacing: 6,
    finalize: 6
  })
  assert.deepEqual(
    state.events.slice(
      ruleOrder.length * files.length,
      ruleOrder.length * (files.length + 1)
    ),
    ruleOrder
  )
})

test('`processBatchSync` stops at the first failing document and rule', function () {
  const state = createState()
  const processor = createProcessor(state)
  const files = Array.from({length: 10}, () => manuscript)
  files[7] = brokenManuscript
  const expectedEvents = Array.from({length: 7}, () => ruleOrder)
    .flat()
    .concat(ruleOrder.slice(0, 3))

  assert.throws(function () {
    processor.processBatchSync(files)
  }, /boundary-check: expected 3 paragraphs, got 4/)

  assert.deepEqual(state.calls, {
    normalize: 8,
    numbering: 8,
    'boundary-check': 8,
    spacing: 7,
    finalize: 7
  })
  assert.deepEqual(state.events, expectedEvents)
})
