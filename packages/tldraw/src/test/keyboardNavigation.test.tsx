import { Editor, TLShapeId, createShapeId } from '@bigbluebutton/editor'
import { act, fireEvent, render } from '@testing-library/react'
import { Tldraw } from '../lib/Tldraw'

jest.mock('../lib/ui/hooks/usePreloadAssets', () => ({
	usePreloadAssets: () => ({ done: true, error: false }),
}))

const ids = {
	a: createShapeId('a'),
	b: createShapeId('b'),
	c: createShapeId('c'),
	locked: createShapeId('locked'),
}

let editor: Editor
let canvas: HTMLElement

const text = () =>
	[...document.querySelectorAll('[role=status]')].map((n) => n.textContent).join('|')

const press = (key: string, options: Partial<KeyboardEventInit> = {}) =>
	act(() => {
		const init = { key, code: key, bubbles: true, cancelable: true, ...options }
		fireEvent.keyDown(document.activeElement!, init)
		fireEvent.keyUp(document.activeElement!, init)
	})

const wait = (ms: number) => act(() => void jest.advanceTimersByTime(ms))

async function setup(props = {}) {
	await act(async () => {
		render(
			<Tldraw
				keyboardNavigation
				announceChanges
				autoFocus={false}
				{...props}
				onMount={(e) => {
					editor = e
				}}
			/>
		)
	})
	canvas = document.querySelector<HTMLElement>('.tl-canvas')!
	act(() => {
		editor.createShapes([
			{ id: ids.c, type: 'geo', x: 0, y: 500, props: { w: 100, h: 100 } },
			{ id: ids.b, type: 'geo', x: 300, y: 0, props: { w: 100, h: 100, geo: 'ellipse' } },
			{ id: ids.a, type: 'note', x: 0, y: 0, props: { text: 'first\nnote' } },
			{ id: ids.locked, type: 'geo', x: 0, y: 200, isLocked: true },
		])
	})
}

const selected = () => editor.getSelectedShapeIds() as TLShapeId[]

beforeEach(() => {
	jest.useFakeTimers()
})
afterEach(() => {
	jest.useRealTimers()
	document.body.innerHTML = ''
})

describe('without the prop', () => {
	it('changes nothing about the canvas', async () => {
		await setup({ keyboardNavigation: false, announceChanges: false })
		expect(canvas.hasAttribute('tabindex')).toBe(false)
		expect(canvas.hasAttribute('role')).toBe(false)
		expect(document.querySelector('[role=status]')).toBeNull()
	})
})

describe('keyboard navigation', () => {
	beforeEach(async () => {
		await setup()
		act(() => canvas.focus())
	})

	it('names the canvas and keeps the focus on it', () => {
		expect(canvas.tabIndex).toBe(0)
		expect(canvas.getAttribute('aria-label')).toBe('Whiteboard')
		const help = document.getElementById(canvas.getAttribute('aria-describedby')!)
		expect(help!.textContent).toMatch(/Page down/)
		expect(document.activeElement).toBe(canvas)
		expect(editor.getInstanceState().isFocused).toBe(true)
		press('PageDown')
		press('Escape')
		expect(selected()).toEqual([])
		expect(document.activeElement).toBe(canvas)
	})

	it('goes through the shapes in reading order, without the locked ones', () => {
		const order = [1, 2, 3, 4].map(() => {
			press('PageDown')
			return selected()[0]
		})
		expect(order).toEqual([ids.a, ids.b, ids.c, ids.a])
		press('PageUp')
		expect(selected()).toEqual([ids.c])
	})

	it('says what is selected', () => {
		press('PageDown')
		expect(text()).toContain('Note, first note. 1 of 3.')
		press('PageDown')
		expect(text()).toContain('Ellipse. 2 of 3.')
	})

	it('never captures Tab', () => {
		const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
		act(() => void canvas.dispatchEvent(event))
		expect(event.defaultPrevented).toBe(false)
	})

	it.each(['geo', 'note', 'arrow', 'line', 'frame'])('adds a shape: %s', (tool) => {
		const before = editor.getCurrentPageShapeIds().size
		act(() => void editor.setCurrentTool(tool))
		press('Enter')
		expect(editor.getCurrentPageShapeIds().size).toBe(before + 1)
		expect(editor.getOnlySelectedShape()!.type).toBe(tool)
		const { center } = editor.getSelectionPageBounds()!
		const middle = editor.getViewportPageBounds().center
		expect(center.x).toBeCloseTo(middle.x, 0)
		expect(center.y).toBeCloseTo(middle.y, 0)
		expect(text()).toContain('Added')
		// The same key press must not go on to edit it.
		expect(editor.getEditingShapeId()).toBeNull()
		// The hidden name field of a frame has autoFocus. It gets the focus in jsdom, not in browsers.
		if (tool !== 'frame') expect(document.activeElement).toBe(canvas)
		act(() => void editor.undo())
		expect(editor.getCurrentPageShapeIds().size).toBe(before)
	})

	it('adds a text and edits it', () => {
		act(() => void editor.setCurrentTool('text'))
		press('Enter')
		expect(editor.getEditingShape()!.type).toBe('text')
	})

	it('does not put a shape exactly on another', () => {
		for (let i = 0; i < 2; i++) {
			act(() => void editor.setCurrentTool('geo'))
			press('Enter')
		}
		const [one, two] = editor.getCurrentPageShapes().slice(-2)
		expect(two.x - one.x).toBeCloseTo(20)
	})

	it('says so when a tool needs a pointer', () => {
		const before = editor.getCurrentPageShapeIds().size
		act(() => void editor.setCurrentTool('draw'))
		press('Enter')
		expect(text()).toContain('needs a pointer')
		expect(editor.getCurrentPageShapeIds().size).toBe(before)
	})

	it('resizes, from the top left corner, and undoes it in one step', () => {
		press('PageUp')
		const box = () => editor.getShapePageBounds(ids.c)!
		press('ArrowRight', { ctrlKey: true })
		press('ArrowDown', { ctrlKey: true, shiftKey: true })
		expect([box().x, box().y, box().w, box().h].map(Math.round)).toEqual([0, 500, 110, 101])
		wait(500)
		expect(text()).toContain('Resized to 110 by 101.')
		act(() => void editor.undo())
		act(() => void editor.undo())
		expect(Math.round(box().w)).toBe(100)
	})

	it('resizes a rotated shape along its own sides', () => {
		act(() => {
			editor.updateShapes([{ id: ids.b, type: 'geo', rotation: 0.5 }])
			editor.setSelectedShapes([ids.b])
		})
		press('ArrowRight', { ctrlKey: true })
		const { props, x, y } = editor.getShape(ids.b) as any
		expect([props.w, props.h, x, y].map(Math.round)).toEqual([110, 100, 300, 0])
	})

	it('does not shrink a shape to nothing', () => {
		act(() => void editor.setSelectedShapes([ids.b]))
		for (let i = 0; i < 15; i++) press('ArrowLeft', { ctrlKey: true })
		expect(Math.round(editor.getShapePageBounds(ids.b)!.w)).toBe(10)
	})

	it('announces a move once, when it is over', () => {
		editor.store.onAfterChange = undefined
		press('PageDown')
		press('PageDown')
		for (let i = 0; i < 3; i++) {
			press('ArrowRight')
			wait(50)
		}
		expect(text()).not.toContain('Moved')
		wait(500)
		expect(text()).toContain('Moved to 303, 0.')
	})

	it('announces what is deleted, in an app that replaces the handlers of the store', () => {
		editor.store.onAfterChange = undefined
		editor.store.onAfterDelete = undefined
		press('PageDown')
		act(() => void editor.deleteShapes(editor.getSelectedShapeIds()))
		wait(100)
		expect(text()).toContain('Deleted Note, first note.')
	})

	it('changes nothing when read-only', () => {
		act(() => {
			editor.setSelectedShapes([ids.b])
			editor.updateInstanceState({ isReadonly: true })
		})
		press('ArrowRight', { ctrlKey: true })
		expect(Math.round(editor.getShapePageBounds(ids.b)!.w)).toBe(100)
		act(() => void editor.setCurrentTool('geo'))
		press('Enter')
		expect(editor.getCurrentPageShapeIds().size).toBe(4)
	})
})

describe('changes of others', () => {
	const remote = (fn: () => void) => act(() => editor.store.mergeRemoteChanges(fn))
	const add = (n: number, from = 0) =>
		remote(() => {
			const base = editor.getShape(ids.b)!
			for (let i = from; i < from + n; i++) {
				editor.store.put([{ ...base, id: createShapeId(`r${i}`), index: `b${i + 1}` as any }])
			}
		})

	beforeEach(async () => {
		await setup()
		wait(2000)
	})

	it('are announced together', () => {
		add(2)
		wait(3000)
		add(2, 2)
		remote(() => editor.store.remove([ids.c]))
		expect(text()).not.toMatch(/others/)
		wait(2100)
		expect(text()).toContain('Shapes added by others: 4. Shapes removed by others: 1.')
	})

	it('are not announced when nothing is left of them, nor when they are updates', () => {
		add(1)
		remote(() => editor.store.remove([createShapeId('r0')]))
		remote(() => editor.store.update(ids.b, (s: any) => ({ ...s, x: 5 })))
		wait(6000)
		expect(text()).not.toMatch(/others/)
	})

	it('do not include the shapes of a page that was just opened', () => {
		add(1)
		act(() => {
			const page = editor.createPage({ name: 'two' }).getPages().at(-1)!
			editor.setCurrentPage(page.id)
		})
		remote(() => {
			const base = editor.getShape(ids.b)!
			editor.store.put([{ ...base, id: createShapeId('p2'), parentId: editor.getCurrentPageId() }])
		})
		wait(6000)
		expect(text()).not.toMatch(/others/)
	})

	it('are not one’s own', () => {
		act(() => void editor.createShapes([{ type: 'geo', x: 1, y: 1 }]))
		wait(6000)
		expect(text()).not.toMatch(/others/)
	})
})

describe('names and states', () => {
	it('of the tools', async () => {
		await setup()
		const tool = (id: string) => document.querySelector(`[data-testid="tools.${id}"]`)!
		expect(tool('select').getAttribute('aria-pressed')).toBe('true')
		act(() => void editor.setCurrentTool('draw'))
		expect(tool('select').getAttribute('aria-pressed')).toBe('false')
		expect(tool('draw').getAttribute('aria-pressed')).toBe('true')
		expect(tool('draw').closest('[role=group]')!.getAttribute('aria-label')).toBe('Tools')
	})
})
