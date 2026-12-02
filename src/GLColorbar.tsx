import { useEffect, useRef } from 'react'
import { VIRIDIS_GLSL, createQuadProgram } from './gl'

const FRAG_SRC = `
precision mediump float;
varying vec2 vUv;
${VIRIDIS_GLSL}
void main() {
  float t = 1.0 - vUv.y; // top of the bar = highest value
  gl_FragColor = vec4(viridis(t), 1.0);
}
`

type GLColorbarProps = {
  className?: string
}

// Vertical viridis gradient, reusable anywhere a legend is needed.
export default function GLColorbar({ className }: GLColorbarProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current!
    const gl = canvas.getContext('webgl')!
    createQuadProgram(gl, FRAG_SRC)

    canvas.width = 2
    canvas.height = 256
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.clearColor(1, 1, 1, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }, [])

  return <canvas ref={canvasRef} className={className} />
}
