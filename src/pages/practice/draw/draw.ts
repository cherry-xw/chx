export default async function start(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgpu')
  if (!context) {
    throw new Error('WebGPU not supported')
  }
  const adapter = await navigator.gpu.requestAdapter()
  if (!adapter) {
    throw new Error('WebGPU not supported')
  }
  const device = await adapter.requestDevice()
  const canvasFormat = navigator.gpu.getPreferredCanvasFormat()
  context.configure({
    device: device,
    format: canvasFormat,
    alphaMode: 'opaque' // alphaMode: 'opaque',
  })
  // 定义顶点数据
  const vertices = new Float32Array([
    // Triangle 1 (Blue)
    -0.8, -0.8, 0.8, -0.8, 0.8, 0.8,
    // Triangle 2 (Red)
    -0.8, -0.8, 0.8, 0.8, -0.8, 0.8
  ])

  // 创建一个缓冲区，用于存储顶点数据
  const vertexBuffer = device.createBuffer({
    label: 'Cell vertices',
    size: vertices.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
  })
  // 将顶点数据写入缓冲区
  device.queue.writeBuffer(vertexBuffer, /*bufferOffset=*/ 0, vertices)

  // 创建一个着色器模块
  const cellShaderModule = device.createShaderModule({
    label: 'Cell shader',
    code: /* wgsl */ `
      @vertex
      fn vertexMain(@location(0) pos: vec2f) ->
        @builtin(position) vec4f {
        return vec4f(pos, 0, 1);
      }
      @fragment
      fn fragmentMain() -> @location(0) vec4f {
        return vec4f(1, 0, 0, 1); // (Red, Green, Blue, Alpha)
      }
    `
  })
  // 创建一个渲染管线
  const vertexBufferLayout = {
    arrayStride: 8,
    attributes: [
      {
        format: 'float32x2' as const,
        offset: 0,
        shaderLocation: 0 // Position, see vertex shader
      }
    ]
  }
  const cellPipeline = device.createRenderPipeline({
    label: 'Cell pipeline',
    layout: 'auto',
    vertex: {
      module: cellShaderModule,
      entryPoint: 'vertexMain',
      buffers: [vertexBufferLayout]
    },
    fragment: {
      module: cellShaderModule,
      entryPoint: 'fragmentMain',
      targets: [
        {
          format: canvasFormat
        }
      ]
    }
  })
  return {
    draw() {
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }]
      })
      const side = Math.min(canvas.width, canvas.height)
      pass.setViewport((canvas.width - side) / 2, (canvas.height - side) / 2, side, side, 0, 1)
      pass.setPipeline(cellPipeline)
      pass.setVertexBuffer(0, vertexBuffer)
      pass.draw(vertices.length / 2)
      pass.end()
      device.queue.submit([encoder.finish()])
    },
    destroy() { device.destroy() }
  }
}
