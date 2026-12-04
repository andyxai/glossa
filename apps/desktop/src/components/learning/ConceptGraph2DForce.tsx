import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { type LearningGraph } from '../../services/learning/public.ts'
import { graphLayoutStep } from '../../lib/graph-layout'
import { STATE_COLORS, radiusOf } from './concept-graph-theme'
import {
  createForceGraph2D,
  type ForceGraph2DHandle,
  type ForceGraph2DLink,
  type ForceGraph2DNode,
  type ForceGraph2DStats,
} from './force-graph-2d'

export interface ConceptGraph2DForceHandle {
  zoomBy(factor: number): void
  reset(): void
  focusNode(id: string): void
  stats(): ForceGraph2DStats
}

interface Props {
  graph: LearningGraph
  initialPosition: ReadonlyMap<string, { x: number; y: number }>
  selectedId: string | null
  onSelect(id: string | null): void
  onOpen?(id: string): void
}

const toNodes = (graph: LearningGraph): ForceGraph2DNode[] =>
  graph.nodes.map((node) => ({
    id: node.id,
    label: node.label,
    kind: node.kind,
    color: node.kind === 'concept' ? STATE_COLORS[node.state] : null,
    radius: radiusOf(node),
    degree: node.degree,
    sourceCfi: node.sourceCfi,
    bookId: node.bookId,
  }))

const toLinks = (graph: LearningGraph): ForceGraph2DLink[] =>
  graph.edges.map((edge) => ({
    id: edge.id,
    source: edge.from,
    target: edge.to,
    kind: edge.kind,
    weight: edge.weight,
  }))

export const ConceptGraph2DForce = forwardRef<ConceptGraph2DForceHandle, Props>(
  function ConceptGraph2DForce({ graph, initialPosition, selectedId, onSelect, onOpen }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const viewRef = useRef<ForceGraph2DHandle | null>(null)
    const selectedRef = useRef(selectedId)
    const onSelectRef = useRef(onSelect)
    const onOpenRef = useRef(onOpen)
    selectedRef.current = selectedId
    onSelectRef.current = onSelect
    onOpenRef.current = onOpen

    useEffect(() => {
      const canvas = canvasRef.current
      if (!canvas) return
      if (viewRef.current) {
        viewRef.current.update(toNodes(graph), toLinks(graph), initialPosition)
        return
      }
      const view = createForceGraph2D({
        canvas,
        nodes: toNodes(graph),
        links: toLinks(graph),
        initialPosition,
        stepForce: graphLayoutStep(),
        selectedId: selectedRef.current,
        onSelect: (id) => onSelectRef.current(id),
        onOpen: (id) => {
          onOpenRef.current?.(id)
        },
      })
      viewRef.current = view
    }, [graph, initialPosition])

    useEffect(() => {
      return () => {
        viewRef.current?.destroy()
        viewRef.current = null
      }
    }, [])

    useEffect(() => {
      viewRef.current?.setSelected(selectedId)
    }, [selectedId])

    useImperativeHandle(
      ref,
      () => ({
        zoomBy: (factor) => viewRef.current?.zoomBy(factor),
        reset: () => viewRef.current?.fit(),
        focusNode: (id) => viewRef.current?.focusNode(id),
        stats: () =>
          viewRef.current?.stats() ?? {
            nodes: 0,
            edges: 0,
            labels: 0,
            k: 1,
            alpha: 0,
            layoutMs: 0,
            width: 0,
            height: 0,
            bounds: null,
          },
      }),
      [],
    )

    return <canvas ref={canvasRef} className="concept-graph-force-canvas" aria-hidden="true" />
  },
)
