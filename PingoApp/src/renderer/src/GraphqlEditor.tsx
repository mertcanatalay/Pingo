import { buildClientSchema, getIntrospectionQuery, type GraphQLSchema } from 'graphql'
import { useState } from 'react'
import { graphqlErrors } from '../../shared/graphql'
import type { ApiRequest } from '../../shared/types'
import { CodeEditor } from './CodeEditor'

interface Props {
  req: ApiRequest
  schema: GraphQLSchema | null
  onSchema(s: GraphQLSchema): void
  onChange(body: ApiRequest['body']): void
}

export function GraphqlEditor({ req, schema, onSchema, onChange }: Props) {
  const [state, setState] = useState('')
  const body = req.body
  const load = async () => {
    setState('Şema alınıyor…')
    try {
      const r = await window.pingo.introspect({ ...req, body: { type: 'graphql', content: getIntrospectionQuery(), fields: [] } })
      if (!r.ok) throw new Error(r.error)
      const problem = graphqlErrors(r.body)[0]
      if (problem) throw new Error(problem)
      let data
      try { data = JSON.parse(r.body).data } catch { throw new Error(`sunucu JSON döndürmedi (${r.status})`) }
      onSchema(buildClientSchema(data))
      setState('')
    } catch (e) { setState(`Şema alınamadı: ${e instanceof Error ? e.message : e}`) }
  }
  return (
    <>
      <div className="row">
        <input aria-label="Operasyon adı" placeholder="Operasyon adı (birden fazlaysa)" value={body.operationName ?? ''}
          onChange={(e) => onChange({ ...body, operationName: e.target.value })} />
        <button onClick={load}>{schema ? 'Şemayı yenile' : 'Şemayı al'}</button>
        <span className={state.startsWith('Şema alınamadı') ? 'warn' : 'hint'}>{state || (schema ? 'Otomatik tamamlama açık' : '')}</span>
      </div>
      <div className="gql">
        <CodeEditor label="Sorgu" language="graphql" schema={schema} value={body.content}
          onChange={(content) => { if (content !== body.content) onChange({ ...body, content }) }} />
        <div className="gql-vars"><small>Değişkenler (JSON)</small>
          <CodeEditor label="GraphQL değişkenleri" language="json" value={body.variables ?? ''}
            onChange={(variables) => { if (variables !== (body.variables ?? '')) onChange({ ...body, variables }) }} /></div>
      </div>
    </>
  )
}
