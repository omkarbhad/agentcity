import { PerspectiveCamera } from "three"
import { describe, expect, it } from "vitest"
import { createScreenPins } from "./screen-pins"

function setup() {
  const camera = new PerspectiveCamera(50, 1, 1, 1000)
  camera.position.set(0, 0, 100)
  const label = { style: { transform: "", visibility: "" } } as HTMLElement
  return { camera, label, pins: createScreenPins(), pin: { element: label, at: { x: 0, y: 0, z: 0 }, offset: "translate(-50%, -100%)" } }
}

describe("createScreenPins", () => {
  it("moves a label in the frame the camera moves", () => {
    const { camera, label, pins, pin } = setup()
    pins.add(pin)
    pins.follow(camera, 800, 800)
    expect(label.style.transform).toBe("translate3d(400.0px, 400.0px, 0) translate(-50%, -100%)")
    // Nothing has drawn since, so the camera's own matrices are still the old ones
    camera.position.x = 10
    pins.follow(camera, 800, 800)
    expect(label.style.transform).toContain("translate3d(314.2px, 400.0px, 0)")
  })

  it("puts a new label in its place at once, and leaves a removed one alone", () => {
    const { camera, label, pins, pin } = setup()
    pins.follow(camera, 800, 800)
    const remove = pins.add(pin)
    expect(label.style.transform).toContain("400.0px, 400.0px")
    remove()
    camera.position.x = 10
    pins.follow(camera, 800, 800)
    expect(label.style.transform).toContain("400.0px, 400.0px")
  })

  it("hides what is behind the camera", () => {
    const { camera, label, pins, pin } = setup()
    pins.add(pin)
    camera.position.z = -100
    pins.follow(camera, 800, 800)
    expect(label.style.visibility).toBe("hidden")
  })
})
