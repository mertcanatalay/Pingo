import { json } from '@codemirror/lang-json'
import { Compartment, EditorState } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { EditorView } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { graphql, updateSchema } from 'cm6-graphql'
import type { GraphQLSchema } from 'graphql'
import { useEffect, useRef } from 'react'

interface Props { label: string; value: string; language: 'json' | 'text' | 'graphql'; schema?: GraphQLSchema | null; onChange(value: string): void }

export function CodeEditor({ label, value, language, schema, onChange }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const syntax = useRef(new Compartment())
  const callback = useRef(onChange)
  callback.current = onChange

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup, oneDark, EditorView.lineWrapping, syntax.current.of([]),
          EditorView.contentAttributes.of({ 'aria-label': label }),
          EditorView.updateListener.of((u) => { if (u.docChanged) callback.current(u.state.doc.toString()) })
        ]
      })
    })
    view.current = v
    return () => v.destroy()
  }, [])
  useEffect(() => {
    view.current!.dispatch({ effects: syntax.current.reconfigure(language === 'json' ? json() : language === 'graphql' ? graphql() : []) })
  }, [language])
  useEffect(() => { if (language === 'graphql' && schema) updateSchema(view.current!, schema) }, [language, schema])
  // Dışarıdan gelen değişiklik (başka istek açma, biçimlendirme).
  useEffect(() => {
    const v = view.current!
    if (v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } })
  }, [value])
  return <div className="code" ref={host} />
}
