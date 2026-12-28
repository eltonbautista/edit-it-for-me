import type { CSSProperties } from 'react'
import type { Box, Size } from '../core/layers'

/** A place on the reel's frame as shares of it, so that it is right however large the preview is. */
export const boxStyle = (box: Box, frame: Size): CSSProperties => ({
  left: `${(box.x / frame.width) * 100}%`, top: `${(box.y / frame.height) * 100}%`,
  width: `${(box.width / frame.width) * 100}%`, height: `${(box.height / frame.height) * 100}%`,
})
