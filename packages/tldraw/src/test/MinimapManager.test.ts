import { Box2d } from '@bigbluebutton/editor'
import { MinimapManager } from '../lib/ui/components/NavigationZone/MinimapManager'
import { TestEditor } from './TestEditor'

it('finds the page point after the layout moved the canvas', () => {
	const minimap = new MinimapManager(new TestEditor())
	const cvs = document.createElement('canvas')
	let left = 100
	cvs.getBoundingClientRect = () => ({ left, top: 50 } as DOMRect)
	minimap.cvs = cvs
	minimap.canvasScreenBounds.set(left, 50, 200, 100)
	minimap.contentPageBounds = new Box2d(0, 0, 2000, 1000)
	minimap.updateContentScreenBounds()
	minimap.updateCanvasPageBounds()

	expect(minimap.getPagePoint(200, 100)).toMatchObject({ x: 1000, y: 500 })
	left = 400
	expect(minimap.getPagePoint(500, 100)).toMatchObject({ x: 1000, y: 500 })
})
