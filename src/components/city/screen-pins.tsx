"use client"

import { useLayoutEffect, useRef, type HTMLAttributes } from "react"
import { Vector3, type Camera } from "three"

/** A place in the city. */
export interface Place { x: number; y: number; z: number }

interface Pin { element: HTMLElement; at: Place; offset: string }

/** Holds labels on their places: `follow` moves them in the same frame that draws the city. */
export interface ScreenPins {
  add: (pin: Pin) => () => void
  follow: (camera: Camera, width: number, height: number) => void
}

const point = new Vector3()

export function createScreenPins(): ScreenPins {
  const pins = new Set<Pin>()
  let view: { camera: Camera; width: number; height: number } | null = null
  const put = ({ element, at, offset }: Pin) => {
    if (!view) return
    point.set(at.x, at.y, at.z).project(view.camera)
    const behind = point.z > 1
    element.style.visibility = behind ? "hidden" : ""
    if (behind) return
    const x = (point.x * 0.5 + 0.5) * view.width
    const y = (-point.y * 0.5 + 0.5) * view.height
    element.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) ${offset}`
  }
  return {
    add(pin) {
      pins.add(pin)
      put(pin)
      return () => { pins.delete(pin) }
    },
    follow(camera, width, height) {
      // three brings the camera up to date only when it draws, which is after this
      camera.updateMatrixWorld()
      view = { camera, width, height }
      pins.forEach(put)
    },
  }
}

/** A label on a place in the city. `offset` is a CSS transform: which side of the place it is on. */
export function Pinned({ pins, at, offset, ...rest }: { pins: ScreenPins; at: Place; offset: string } & HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null)
  const { x, y, z } = at
  useLayoutEffect(() => pins.add({ element: ref.current!, at: { x, y, z }, offset }), [pins, x, y, z, offset])
  return <div ref={ref} {...rest} />
}

/** What the scene found to name, for an overlay outside the canvas, and the pins that move it. */
export interface LabelChannel<Frame> {
  pins: ScreenPins
  emit: (frame: Frame) => void
  subscribe: (listener: (frame: Frame) => void) => () => void
  getLatest: () => Frame
}

export function createChannel<Frame>(empty: Frame): LabelChannel<Frame> {
  let latest = empty
  const listeners = new Set<(frame: Frame) => void>()
  return {
    pins: createScreenPins(),
    emit(frame) {
      latest = frame
      listeners.forEach((listener) => listener(frame))
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getLatest: () => latest,
  }
}

/** While the camera moves, how often to choose again which labels fit. Those shown move each frame. */
export const CHOOSE_EVERY_MS = 120
