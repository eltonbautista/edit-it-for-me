"""
applevision.py - tells people from what is behind them with Vision, which is part of macOS 12 and later.

It is far better at hair, hands and clothes than the model background.py has for other computers, needs no download,
and runs on the Mac's neural engine, so the processor stays cool. Nothing leaves the machine.
"""
import sys
from functools import lru_cache
from typing import Any, Callable, Optional

import numpy as np

BALANCED = 1   # its middle quality, 8 ms a frame: the best takes four times as long for the same outline


@lru_cache(maxsize=None)
def _frameworks() -> Optional[Any]:
    """(objc, Quartz, Vision), or None where they are not."""
    if sys.platform != "darwin":
        return None
    try:
        import objc
        import Quartz
        import Vision
    except ImportError:
        return None
    return (objc, Quartz, Vision) if hasattr(Vision, "VNGeneratePersonSegmentationRequest") else None


@lru_cache(maxsize=None)
def available() -> bool:
    """Whether it works here: asked of a blank picture, as a Mac without a screen or a neural engine may refuse."""
    if _frameworks() is None:
        return False
    try:
        watch()(np.zeros((64, 64, 3), np.uint8))
    except Exception:   # whatever it is, there is the other model
        return False
    return True


def watch() -> Callable[[np.ndarray], np.ndarray]:
    """
    For one stretch of footage: what to call with each of its frames in turn (RGB, any size), for how sure Vision is
    that each part is a person, 0 to 1, in a shape of its own. It steadies its answers by the frames before, so another
    stretch needs another one.
    """
    objc, quartz, vision = _frameworks()
    request = vision.VNGeneratePersonSegmentationRequest.alloc().initWithCompletionHandler_(None)
    request.setQualityLevel_(BALANCED)
    request.setOutputPixelFormat_(quartz.kCVPixelFormatType_OneComponent8)
    handler = vision.VNSequenceRequestHandler.alloc().init()

    def look(rgb: np.ndarray) -> np.ndarray:
        height, width = rgb.shape[:2]
        pixels = np.full((height, width, 4), 255, np.uint8)
        pixels[..., :3] = rgb[..., ::-1]
        data = bytearray(pixels.tobytes())   # has to be writable, and to outlive the request
        with objc.autorelease_pool():
            problem, picture = quartz.CVPixelBufferCreateWithBytes(
                None, width, height, quartz.kCVPixelFormatType_32BGRA, data, width * 4, None, None, None, None)
            done, error = (False, problem) if problem else \
                handler.performRequests_onCVPixelBuffer_error_([request], picture, None)
            if not done:
                raise RuntimeError(f"Vision could not look at the picture: {error}")
            mask = request.results()[0].pixelBuffer()
            quartz.CVPixelBufferLockBaseAddress(mask, quartz.kCVPixelBufferLock_ReadOnly)
            try:
                across, down, row = (quartz.CVPixelBufferGetWidth(mask), quartz.CVPixelBufferGetHeight(mask),
                                     quartz.CVPixelBufferGetBytesPerRow(mask))
                raw = quartz.CVPixelBufferGetBaseAddress(mask).as_buffer(row * down)
                found = np.frombuffer(raw, np.uint8).reshape(down, row)[:, :across].astype(np.float32) / 255
            finally:
                quartz.CVPixelBufferUnlockBaseAddress(mask, quartz.kCVPixelBufferLock_ReadOnly)
        return found

    return look
