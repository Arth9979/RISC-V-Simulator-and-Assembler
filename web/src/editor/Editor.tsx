// Assembly editor: CodeMirror 6 with RISC-V highlighting, assembler diagnostics, and markers for the
// source lines of the instructions currently in the pipeline.
import { useEffect, useRef, type RefObject } from 'react'
import { EditorState, RangeSet, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  drawSelection,
  gutter,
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
  { tag: tags.keyword, color: 'var(--syntax-mnemonic)' },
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

// ---- breakpoints: gutter markers that move with their lines while the program is edited
class BreakpointMarker extends GutterMarker {
  toDOM() {
    const el = document.createElement('div')
    el.className = 'cm-bp-dot'
    return el
  }
}
const bpMarker = new BreakpointMarker()
const toggleBp = StateEffect.define<number>()          // document position of the line
const setBps = StateEffect.define<number[]>()          // line numbers
const bpField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    set = set.map(tr.changes)
    for (const e of tr.effects) {
      if (e.is(toggleBp)) {
        let on = false
        set.between(e.value, e.value, () => { on = true })
        set = on ? set.update({ filter: (from) => from !== e.value }) : set.update({ add: [bpMarker.range(e.value)] })
      } else if (e.is(setBps)) {
        const lines = e.value.filter((n) => n >= 1 && n <= tr.state.doc.lines).sort((a, b) => a - b)
        set = RangeSet.of(lines.map((n) => bpMarker.range(tr.state.doc.line(n).from)))
      }
    }
    return set
  },
})
const bpLines = (state: EditorState) => {
  const out: number[] = []
  state.field(bpField).between(0, state.doc.length, (from) => { out.push(state.doc.lineAt(from).number) })
  return [...new Set(out)]
}
const bpGutter = gutter({
  class: 'cm-bp-gutter',
  markers: (v) => v.state.field(bpField),
  initialSpacer: () => bpMarker,
  renderEmptyElements: true, // every line gets a cell, so the hover hint shows where to click
  domEventHandlers: {
    mousedown(view, line) {
      view.dispatch({ effects: toggleBp.of(line.from) })
      return true
    },
  },
})

export interface EditorApi {
  toggleBreakpointAtCursor: () => void
}

interface Props {
  docId: string                               // which file: each keeps its own undo history and breakpoints
  value: string
  onChange: (value: string) => void
  diagnostics: Diagnostic[]
  stageLines: Map<number, StageName[]>
  breakpoints: number[]                       // initial line numbers; later changes come from the editor
  onBreakpoints: (lines: number[]) => void
  apiRef?: RefObject<EditorApi | null>
}

export function Editor({ docId, value, onChange, diagnostics, stageLines, breakpoints, onBreakpoints, apiRef }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const states = useRef(new Map<string, EditorState>())   // files not on screen
  const shown = useRef(docId)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const onBpRef = useRef(onBreakpoints)
  onBpRef.current = onBreakpoints

  const create = (doc: string, lines: number[]) => {
    const state = EditorState.create({
      doc,
      extensions: [
        bpField,
        bpGutter,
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
          if (u.startState.field(bpField) !== u.state.field(bpField)) onBpRef.current(bpLines(u.state))
        }),
        EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { overflow: 'auto' } }),
      ],
    })
    return state.update({ effects: setBps.of(lines) }).state
  }

  useEffect(() => {
    const v = new EditorView({ parent: host.current!, state: create(value, breakpoints) })
    view.current = v
    if (apiRef)
      apiRef.current = {
        toggleBreakpointAtCursor: () => v.dispatch({ effects: toggleBp.of(v.state.doc.lineAt(v.state.selection.main.head).from) }),
      }
    return () => v.destroy()
    // the editor is created once; later `value` and `docId` changes are applied below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const v = view.current
    if (!v) return
    if (shown.current !== docId) {
      // another file: keep this one's state (undo history, cursor) and bring back the other's
      states.current.set(shown.current, v.state)
      shown.current = docId
      const saved = states.current.get(docId)
      states.current.delete(docId)
      v.setState(saved && saved.doc.toString() === value ? saved : create(value, breakpoints))
      v.dispatch({ effects: setStageLines.of(stageLines) })
    } else if (v.state.doc.toString() !== value) {
      // a different program was loaded into this file (example or file): its old breakpoints no longer apply
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value }, effects: setBps.of(breakpoints) })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, value])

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
  }, [diagnostics, docId])

  useEffect(() => {
    view.current?.dispatch({ effects: setStageLines.of(stageLines) })
  }, [stageLines])

  return <div className="editor" ref={host} />
}
