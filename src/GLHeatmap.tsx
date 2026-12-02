import { useEffect, useRef } from 'react'
import type { MouseEvent } from 'react'
import { VIRIDIS_GLSL, createQuadProgram } from './gl'

const FRAG_SRC = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uTex;
${VIRIDIS_GLSL}
void main() {
  vec4 tex = texture2D(uTex, vUv);
  gl_FragColor = vec4(viridis(tex.r), tex.a);
}
`

type GLHeatmapProps = {
  src: string
  className?: string
  binsX?: number
  binsY?: number
  onHoverBin?: (col: number, row: number) => void
  onLeaveBin?: () => void
  onClickBin?: (col: number, row: number) => void
}

export default function GLHeatmap({
  src,
  className,
  binsX,
  binsY,
  onHoverBin,
  onLeaveBin,
  onClickBin,
}: GLHeatmapProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current!
    const gl = canvas.getContext('webgl')!
    createQuadProgram(gl, FRAG_SRC)

    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    const image = new Image()
    image.onload = () => {
      canvas.width = image.width
      canvas.height = image.height
      gl.viewport(0, 0, canvas.width, canvas.height)

      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)

      gl.enable(gl.BLEND)
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
      gl.clearColor(1, 1, 1, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }
    image.src = src
  }, [src])

  function resolveBin(e: MouseEvent<HTMLCanvasElement>): [number, number] | null {
    if (!binsX || !binsY) return null
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    const col = Math.min(binsX - 1, Math.max(0, Math.floor((x / rect.width) * binsX)))
    const row = Math.min(binsY - 1, Math.max(0, Math.floor((y / rect.height) * binsY)))
    return [col, row]
  }

  function handleMouseMove(e: MouseEvent<HTMLCanvasElement>) {
    if (!onHoverBin) return
    const bin = resolveBin(e)
    if (bin) onHoverBin(...bin)
  }

  function handleClick(e: MouseEvent<HTMLCanvasElement>) {
    if (!onClickBin) return
    const bin = resolveBin(e)
    if (bin) onClickBin(...bin)
  }

  return (
    <canvas
      ref={canvasRef}
      className={className}
      onMouseMove={onHoverBin ? handleMouseMove : undefined}
      onMouseLeave={onLeaveBin}
      onClick={onClickBin ? handleClick : undefined}
    />
  )
}
