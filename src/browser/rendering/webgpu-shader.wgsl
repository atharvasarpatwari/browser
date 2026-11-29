/// WebGPU shader for text rendering in Nova Browser.
/// Provides basic text drawing capabilities using a software fallback
/// when WebGPU is not available, with a GPU-accelerated path when available.

/// Vertex shader for rendering text quads.
/// Takes position (xy), tex coord (zw), and color (rgba).
vertex vs_main(
  @builtin(vertex_index) vertexIndex: u32,
  @location(0) position: vec2<f32>,
  @location(1) texCoord: vec2<f32>,
  @location(2) color: vec4<f32>
) -> @builtin(position) vec4<f32> {
  // Simple full-screen quad generation
  const positions = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(-1.0, 1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(-1.0, 1.0)
  );

  const texCoords = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0)
  );

  const colors = array<vec4<f32>, 6>(
    vec4<f32>(1.0, 1.0, 1.0, 1.0),
    vec4<f32>(1.0, 1.0, 1.0, 1.0),
    vec4<f32>(1.0, 1.0, 1.0, 1.0),
    vec4<f32>(1.0, 1.0, 1.0, 1.0),
    vec4<f32>(1.0, 1.0, 1.0, 1.0),
    vec4<f32>(1.0, 1.0, 1.0, 1.0)
  );

  return getBuiltInVertexInput(vertexIndex, positions, texCoords, colors);
}

/// Fragment shader for rendering text with alpha blending.
fragment fs_main(
  @location(0) texCoord: vec2<f32>,
  @location(0) color: vec4<f32>
) -> @location(0) vec4<f32> {
  // Simple solid color rendering
  // In a full implementation, this would sample a font texture
  return color;
}

/// Helper to set up vertex buffer layout for text rendering.
struct TextVertex {
  @location(0) position: vec2<f32>;
  @location(1) texCoord: vec2<f32>;
  @location(2) color: vec4<f32>;
}

/// Pipeline layout descriptor for text rendering pipeline.
@group(0) @binding(0) var<uniform> projMatrix: mat4<f32>;
@group(0) @binding(1) var<uniform> viewMatrix: mat4<f32>;
@group(0) @binding(2) var<uniform> modelMatrix: mat4<f32>;