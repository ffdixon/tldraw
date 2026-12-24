import {
	Editor,
	TLParentId,
	TLShape,
	TLShapeId,
	TLShapePartial,
	Vec2d,
	createShapeId,
	isShape,
	preventDefault,
	stopEventPropagation,
	useEditor,
} from '@bigbluebutton/editor'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from '../hooks/useTranslation/useTranslation'

type Messages = ReturnType<typeof useTranslation>

/** How far one press of an arrow key resizes, in page units. With shift: 1. */
const RESIZE_STEP = 10
const MIN_SIZE = 10
/** Holding an arrow key is announced once, when it is over. */
const SETTLE_MS = 400
/** Changes of others are gathered for this long. */
const REMOTE_BATCH_MS = 5000
/** The shapes of a page that has just been opened are not news. */
const PAGE_SETTLE_MS = 1500
const MAX_TEXT = 80
const MAX_DELETED = 3

const RESIZE_KEYS: Record<string, [x: number, y: number]> = {
	ArrowLeft: [-1, 0],
	ArrowRight: [1, 0],
	ArrowUp: [0, -1],
	ArrowDown: [0, 1],
}

function fill(message: string, values: Record<string, string | number>) {
	return message.replace(/\{(\w+)\}/g, (all, key) => (key in values ? String(values[key]) : all))
}

/** What a shape is called: its kind, and the beginning of its text. */
function describeShape(shape: TLShape, msg: Messages) {
	const { geo, text, name } = shape.props as { geo?: string; text?: unknown; name?: unknown }
	const key = geo ? `geo-style.${geo}` : `tool.${shape.type}`
	const translated = msg(key)
	const kind = translated === key ? shape.type : translated
	const words = [text, name].find((value) => typeof value === 'string' && value.trim()) as
		| string
		| undefined
	if (!words) return kind
	const line = words.trim().replace(/\s+/g, ' ')
	return `${kind}, ${line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT)}…` : line}`
}

/**
 * The shapes one can go through, in reading order. Locked shapes are not among them, as they
 * cannot be selected with the pointer either.
 */
function getReachableShapes(editor: Editor) {
	return editor
		.getSortedChildIdsForParent(editor.getCurrentPageId())
		.map((id) => ({ shape: editor.getShape(id)!, bounds: editor.getShapePageBounds(id) }))
		.filter(({ shape, bounds }) => bounds && !editor.isShapeOrAncestorLocked(shape))
		.sort((a, b) => a.bounds!.minY - b.bounds!.minY || a.bounds!.minX - b.bounds!.minX)
		.map(({ shape }) => shape)
}

/** Selects the next or previous shape; after the last one comes the first. */
function selectNeighbor(editor: Editor, step: 1 | -1) {
	const shapes = getReachableShapes(editor)
	if (!shapes.length) return null
	const selected = editor.getSelectedShapeIds()
	const current = shapes.findIndex(({ id }) => selected.includes(id))
	const index =
		current === -1
			? step === 1
				? 0
				: shapes.length - 1
			: (current + step + shapes.length) % shapes.length
	editor.mark('select with keyboard')
	if (!editor.isIn('select')) editor.setCurrentTool('select')
	editor.setSelectedShapes([shapes[index].id])
	return { shape: shapes[index], index, count: shapes.length }
}

/** What the current tool adds when there is no pointer to draw with. Null: it cannot. */
function getInsertedShape(editor: Editor): Partial<TLShapePartial> | null {
	switch (editor.getCurrentToolId()) {
		case 'geo':
			return { type: 'geo', props: { w: 200, h: 150 } }
		case 'note':
			return { type: 'note' }
		case 'text':
			return { type: 'text', props: { text: '', autoSize: true } }
		case 'frame':
			return { type: 'frame', props: { w: 320, h: 180 } }
		case 'arrow':
			return {
				type: 'arrow',
				props: { start: { type: 'point', x: 0, y: 0 }, end: { type: 'point', x: 200, y: 0 } },
			}
		case 'line': {
			const { handles } = editor.getShapeUtil('line').getDefaultProps() as {
				handles: Record<string, { x: number }>
			}
			return {
				type: 'line',
				props: { handles: { ...handles, end: { ...handles.end, x: 200, y: 0 } } },
			}
		}
		default:
			return null
	}
}

/** Adds the shape of the current tool in the middle of what is visible. */
function insertShape(editor: Editor) {
	const partial = getInsertedShape(editor)
	if (!partial || editor.getInstanceState().isReadonly) return null

	const id = createShapeId()
	editor.mark('insert with keyboard')
	editor.batch(() => {
		editor.createShapes([{ ...partial, id, type: partial.type! }])
		const bounds = editor.getShapePageBounds(id)
		if (!bounds) return
		const { center } = editor.getViewportPageBounds()
		// Do not hide a shape that was added in the same place.
		const isTaken = (x: number, y: number) =>
			editor
				.getCurrentPageShapes()
				.some((s) => s.id !== id && Math.abs(s.x - x) < 1 && Math.abs(s.y - y) < 1)
		let x = center.x - bounds.w / 2
		let y = center.y - bounds.h / 2
		while (isTaken(x, y)) {
			x += 20
			y += 20
		}
		editor.updateShapes([{ id, type: partial.type!, x, y }])
	})
	const shape = editor.getShape(id)
	if (!shape) return null
	editor.setCurrentTool('select')
	editor.setSelectedShapes([id])
	return shape
}

/** Resizes the selection; its top left corner stays where it is. */
function resizeSelection(editor: Editor, dx: number, dy: number, isRepeat: boolean) {
	const bounds = editor.getSelectionRotatedPageBounds()
	if (!bounds || editor.getInstanceState().isReadonly) return false
	const ids = editor.getSelectedShapeIds().filter((id) => {
		const shape = editor.getShape(id)!
		const util = editor.getShapeUtil(shape)
		return !!util.onResize && util.canResize(shape) && !editor.isShapeOrAncestorLocked(shape)
	})
	if (!ids.length) return false

	const scale = new Vec2d(
		dx && bounds.w ? Math.max(MIN_SIZE, bounds.w + dx) / bounds.w : 1,
		dy && bounds.h ? Math.max(MIN_SIZE, bounds.h + dy) / bounds.h : 1
	)
	if (!isRepeat) editor.mark('resize with keyboard')
	editor.batch(() => {
		for (const id of ids) {
			editor.resizeShape(id, scale, {
				scaleOrigin: bounds.point,
				scaleAxisRotation: editor.getSelectionRotation(),
			})
		}
	})
	return true
}

/** A message for screen readers, read out even if the same one comes twice. */
function useAnnouncer() {
	const [message, setMessage] = useState({ text: '', id: 0 })
	const announce = useCallback((text: string) => setMessage(({ id }) => ({ text, id: id + 1 })), [])
	const region = (
		<div role="status" aria-live="polite" className="tlui-visually-hidden">
			<span key={message.id}>{message.text}</span>
		</div>
	)
	return [announce, region] as const
}

/**
 * Makes the canvas a stop of the Tab key, from which shapes can be selected, added, moved, resized
 * and deleted without a pointer. Tab is never captured.
 *
 * @internal
 */
export function KeyboardNavigation() {
	const editor = useEditor()
	const msg = useTranslation()
	const [announce, region] = useAnnouncer()
	const rMsg = useRef(msg)
	rMsg.current = msg
	const instructionsId = `${editor.store.id}-keyboard-instructions`

	useEffect(() => {
		const container = editor.getContainer()
		const canvas = container.querySelector<HTMLElement>('.tl-canvas')
		if (!canvas) return

		const timers = new Set<any>()
		let settle: any
		let isEnterDown = false

		const isOnCanvas = () => container.ownerDocument.activeElement === canvas

		const announceBounds = (key: string) => {
			clearTimeout(settle)
			timers.delete(settle)
			settle = setTimeout(() => {
				const bounds = editor.getSelectionPageBounds()
				if (!bounds) return
				announce(
					fill(rMsg.current(key), {
						x: Math.round(bounds.x),
						y: Math.round(bounds.y),
						w: Math.round(bounds.w),
						h: Math.round(bounds.h),
					})
				)
			}, SETTLE_MS)
			timers.add(settle)
		}

		const handleKeyDown = (e: KeyboardEvent) => {
			// Not for a text field inside a shape.
			if (e.target !== canvas) return
			const isAccel = e.ctrlKey || e.metaKey

			if ((e.key === 'PageDown' || e.key === 'PageUp') && !isAccel && !e.altKey) {
				preventDefault(e)
				stopEventPropagation(e)
				const found = selectNeighbor(editor, e.key === 'PageDown' ? 1 : -1)
				announce(
					found
						? fill(rMsg.current('a11y.selected'), {
								shape: describeShape(found.shape, rMsg.current),
								index: found.index + 1,
								count: found.count,
						  })
						: rMsg.current('a11y.no-shapes')
				)
				return
			}

			if (e.key === 'Enter' && !isAccel && !e.altKey && !e.shiftKey && !editor.isIn('select')) {
				preventDefault(e)
				stopEventPropagation(e)
				if (e.repeat) return
				const shape = insertShape(editor)
				if (!shape) {
					announce(rMsg.current('a11y.tool-needs-pointer'))
					return
				}
				// The select tool would otherwise edit the new shape when the key comes up.
				isEnterDown = true
				announce(fill(rMsg.current('a11y.added'), { shape: describeShape(shape, rMsg.current) }))
				if (shape.type === 'text') {
					editor.setEditingShape(shape.id)
					editor.setCurrentTool('select.editing_shape', { target: 'shape', shape })
				}
				return
			}

			const direction = RESIZE_KEYS[e.key]
			if (direction && isAccel && !e.altKey) {
				preventDefault(e)
				stopEventPropagation(e)
				const step = e.shiftKey ? 1 : RESIZE_STEP
				if (resizeSelection(editor, direction[0] * step, direction[1] * step, e.repeat)) {
					announceBounds('a11y.resized')
				} else if (editor.getSelectedShapeIds().length) {
					announce(rMsg.current('a11y.not-resizable'))
				}
			}
		}

		const handleKeyUp = (e: KeyboardEvent) => {
			if (e.key !== 'Enter' || !isEnterDown) return
			isEnterDown = false
			stopEventPropagation(e)
		}

		// The editor puts the focus on its container when it becomes active, and after Escape. Someone
		// who came with the keyboard would then have to find the way back.
		const handleFocusIn = (e: FocusEvent) => {
			if (e.target === canvas) {
				if (!editor.getInstanceState().isFocused) editor.updateInstanceState({ isFocused: true })
			} else if (e.target === container && e.relatedTarget === canvas) {
				canvas.focus({ preventScroll: true })
			}
		}

		// Whatever moves or deletes the selection, by whichever key. Not with editor.sideEffects: an app
		// that sets store.onAfterChange, as BigBlueButton does, replaces those handlers.
		const stopListening = editor.store.listen(
			({ changes }) => {
				if (!isOnCanvas()) return
				const deleted = Object.values(changes.removed).filter(isShape)
				if (deleted.length) {
					announce(
						deleted
							.map((shape) =>
								fill(rMsg.current('a11y.deleted'), { shape: describeShape(shape, rMsg.current) })
							)
							.slice(0, MAX_DELETED)
							.join(' ')
					)
				}
				if (!editor.isIn('select.idle')) return
				const selected = editor.getSelectedShapeIds()
				for (const [prev, next] of Object.values(changes.updated)) {
					if (!isShape(prev) || !isShape(next) || !selected.includes(next.id)) continue
					if (prev.props === next.props && (prev.x !== next.x || prev.y !== next.y)) {
						announceBounds('a11y.moved')
					}
				}
			},
			{ source: 'user', scope: 'document' }
		)

		canvas.tabIndex = 0
		canvas.setAttribute('role', 'application')
		canvas.setAttribute('aria-describedby', instructionsId)
		canvas.addEventListener('keydown', handleKeyDown)
		canvas.addEventListener('keyup', handleKeyUp)
		container.addEventListener('focusin', handleFocusIn)
		return () => {
			timers.forEach(clearTimeout)
			stopListening()
			canvas.removeAttribute('tabindex')
			canvas.removeAttribute('role')
			canvas.removeAttribute('aria-describedby')
			canvas.removeEventListener('keydown', handleKeyDown)
			canvas.removeEventListener('keyup', handleKeyUp)
			container.removeEventListener('focusin', handleFocusIn)
		}
	}, [editor, announce, instructionsId])

	useEffect(() => {
		const canvas = editor.getContainer().querySelector('.tl-canvas')
		canvas?.setAttribute('aria-label', msg('a11y.canvas'))
		return () => canvas?.removeAttribute('aria-label')
	}, [editor, msg])

	return (
		<>
			<div id={instructionsId} hidden>
				{msg('a11y.instructions')}
			</div>
			{region}
		</>
	)
}

/**
 * Tells screen readers what others add to and remove from the page: one message for all that
 * happens within a few seconds.
 *
 * @internal
 */
export function ChangeAnnouncer() {
	const editor = useEditor()
	const msg = useTranslation()
	const [announce, region] = useAnnouncer()
	const rMsg = useRef(msg)
	rMsg.current = msg

	useEffect(() => {
		const added = new Set<TLShapeId>()
		const removed = new Set<TLShapeId>()
		let timer: any
		let pageId: TLParentId = editor.getCurrentPageId()
		let openedAt = Date.now()

		const flush = () => {
			timer = undefined
			const counts = [
				[added.size, 'a11y.others-added'],
				[removed.size, 'a11y.others-removed'],
			] as const
			const text = counts
				.filter(([count]) => count)
				.map(([count, key]) => fill(rMsg.current(key), { count }))
				.join(' ')
			added.clear()
			removed.clear()
			if (text) announce(text)
		}

		const stop = editor.store.listen(
			({ changes }) => {
				if (editor.getCurrentPageId() !== pageId) {
					pageId = editor.getCurrentPageId()
					openedAt = Date.now()
					added.clear()
					removed.clear()
				}
				if (Date.now() - openedAt < PAGE_SETTLE_MS) return
				for (const record of Object.values(changes.added)) {
					if (!isShape(record) || record.parentId !== pageId || record.isLocked) continue
					if (!removed.delete(record.id)) added.add(record.id)
				}
				for (const record of Object.values(changes.removed)) {
					if (!isShape(record) || record.parentId !== pageId || record.isLocked) continue
					if (!added.delete(record.id)) removed.add(record.id)
				}
				if (!timer && (added.size || removed.size)) timer = setTimeout(flush, REMOTE_BATCH_MS)
			},
			{ source: 'remote', scope: 'document' }
		)
		return () => {
			stop()
			clearTimeout(timer)
		}
	}, [editor, announce])

	return region
}
