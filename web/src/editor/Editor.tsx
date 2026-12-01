// Assembly editor: CodeMirror 6 with RISC-V highlighting, assembler diagnostics, and markers for the
// source lines of the instructions currently in the pipeline.
import { useEffect, useRef } from 'react'
import { EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint'
import { tags } from '@lezer/highlight'
import type { Diagnostic, StageName } from '../sim/types'

const REGISTER = /^(x([12]?\d|3[01])|zero|ra|sp|gp|tp|fp|t[0-6]|s([0-9]|1[01])|a[0-7])$/

const riscv = StreamLanguage.define<{ first: boolean }>({
  name: 'riscv',
  startState: () => ({ first: true }),
  token(stream, state) {
    if (stream.sol()) state.first = true
    if (stream.eatSpace()) return null
    if (stream.peek() === '#') {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/) || stream.match(/^'(?:[^'\\]|\\.)'?/)) return 'string'
    if (stream.match(/^[A-Za-z_.$][\w.$]*(?=\s*:)/)) {
      stream.match(/^\s*:/)
      return 'labelName'
    }
    if (stream.match(/^%(hi|lo)\b/)) return 'operator'
    if (stream.match(/^-?(0x[0-9a-fA-F]+|0b[01]+|\d+)\b/)) return 'number'
    if (stream.match(/^\.?[A-Za-z_][\w.$]*/)) {
      const word = stream.current()
      if (state.first) {
        state.first = false
        return word.startsWith('.') ? 'meta' : 'keyword'
      }
      return REGISTER.test(word) ? 'variableName' : 'name'
    }
    stream.next()
    return null
  },
})

const highlight = HighlightStyle.define([
  { tag: tags.comment, color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: tags.keyword, color: 'var(--syntax-keyword)', fontWeight: '600' },
  { tag: tags.meta, color: 'var(--syntax-directive)' },
  { tag: tags.labelName, color: 'var(--syntax-label)', fontWeight: '600' },
  { tag: tags.variableName, color: 'var(--syntax-register)' },
  { tag: tags.number, color: 'var(--syntax-number)' },
  { tag: tags.string, color: 'var(--syntax-string)' },
  { tag: tags.operator, color: 'var(--syntax-directive)' },
])

// ---- pipeline stage markers: line number (1-based) -> stages holding an instruction from that line
const setStageLines = StateEffect.define<Map<number, StageName[]>>()
const stageField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes)
    for (const e of tr.effects) {
      if (!e.is(setStageLines)) continue
      const b = new RangeSetBuilder<Decoration>()
      const lines = [...e.value.keys()].sort((x, y) => x - y)
      for (const n of lines) {
        if (n < 1 || n > tr.state.doc.lines) continue
        const stages = e.value.get(n)!
        const line = tr.state.doc.line(n)
        b.add(line.from, line.from, Decoration.line({
          attributes: { class: `cm-stage cm-stage-${stages[stages.length - 1]}`, 'data-stages': stages.join(' ') },
        }))
      }
      deco = b.finish()
    }
    return deco
  },
  provide: (f) => EditorView.decorations.from(f),
})

interface Props {
  value: string
  onChange: (value: string) => void
  diagnostics: Diagnostic[]
  stageLines: Map<number, StageName[]>
}

export function Editor({ value, onChange, diagnostics, stageLines }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          history(),
          drawSelection(),
          highlightActiveLine(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          riscv,
          syntaxHighlighting(highlight),
          lintGutter(),
          stageField,
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString())
          }),
          EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { overflow: 'auto' } }),
        ],
      }),
    })
    view.current = v
    return () => v.destroy()
    // the editor is created once; later `value` changes are applied below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const v = view.current
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } })
  }, [value])

  useEffect(() => {
    const v = view.current
    if (!v) return
    const doc = v.state.doc
    const cm: CmDiagnostic[] = diagnostics
      .filter((d) => d.line >= 1 && d.line <= doc.lines)
      .map((d) => {
        const line = doc.line(d.line)
        return { from: line.from, to: line.to, severity: 'error', message: d.message }
      })
    v.dispatch(setDiagnostics(v.state, cm))
  }, [diagnostics])

  useEffect(() => {
    view.current?.dispatch({ effects: setStageLines.of(stageLines) })
  }, [stageLines])

  return <div className="editor" ref={host} />
}
