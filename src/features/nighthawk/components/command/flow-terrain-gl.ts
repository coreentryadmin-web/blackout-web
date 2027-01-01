/** The drawing half of the Night Hawk flow terrain: shaders, geometry and the glow pass. No React, no data fetching. */

export type Vec3 = [number, number, number];
/** One name: where it stands, how tall it is right now, how freshly the sweep lit it, its color, and whether a play is live on it. */
export type Summit = { x: number; z: number; h: number; lit: number; color: Vec3; live: boolean };
export type Scene = {
  summits: Summit[];
  /** Up to four rings rolling out from a name: x, z, radius, strength. */
  waves: [number, number, number, number][];
  sweep: number;
  time: number;
  yaw: number;
  pitch: number;
  dist: number;
  target: Vec3;
  /** Where the dial sits on the canvas, in clip space, so panels can float over the rest. */
  shift: [number, number];
  /** Vertical field of view, as 1 / tan(fov / 2). */
  lens: number;
};

export const MAX_NAMES = 8;
const TILE = 3;
const NOISE = 512;
/** How wide a mountain's foot is, in dial radii. */
const FOOT = 0.19;

/** Tileable value noise, so the rock has no seam. Same numbers every time: the land never changes shape by itself. */
function makeNoise(): Float32Array {
  const rnd = new Float32Array(65536);
  let s = 1234567;
  for (let i = 0; i < rnd.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    rnd[i] = (s >>> 0) / 4294967296;
  }
  const at = (x: number, y: number, f: number, o: number) => rnd[(((y % f) * f + (x % f)) * 7 + o * 977) & 65535];
  const val = (u: number, v: number, f: number, o: number) => {
    const x = Math.floor(u * f);
    const y = Math.floor(v * f);
    let a = u * f - x;
    let b = v * f - y;
    a = a * a * a * (a * (a * 6 - 15) + 10);
    b = b * b * b * (b * (b * 6 - 15) + 10);
    const top = at(x, y, f, o) * (1 - a) + at(x + 1, y, f, o) * a;
    const low = at(x, y + 1, f, o) * (1 - a) + at(x + 1, y + 1, f, o) * a;
    return top * (1 - b) + low * b;
  };
  const out = new Float32Array(NOISE * NOISE * 2);
  for (let j = 0; j < NOISE; j++) {
    for (let i = 0; i < NOISE; i++) {
      const u = i / NOISE;
      const v = j / NOISE;
      let ridge = 0;
      let soft = 0;
      let amp = 0.5;
      let carry = 1;
      for (let o = 0; o < 5; o++) {
        const f = 14 << o;
        const r = (1 - Math.abs(val(u, v, f, o) * 2 - 1)) ** 2;
        ridge += r * amp * carry;
        carry = Math.min(1, r * 1.6);
        if (o < 3) soft += val(u, v, 7 << o, o + 9) * amp;
        amp *= 0.5;
      }
      out[(j * NOISE + i) * 2] = ridge;
      out[(j * NOISE + i) * 2 + 1] = soft / 0.875;
    }
  }
  return out;
}

const LAND = `
uniform sampler2D uNoise;
uniform vec4 uP[${MAX_NAMES}];
uniform vec4 uW[4];
uniform float uTime;
float land(vec2 p){
  vec2 n=textureLod(uNoise,p/${TILE.toFixed(1)}+.5,0.).rg;
  float h=(n.g-.5)*.035*(1.-smoothstep(.78,.98,length(p)));
  for(int i=0;i<${MAX_NAMES};i++){
    if(uP[i].z<=0.)continue;
    float d=distance(p,uP[i].xy);
    float away=smoothstep(.0,.16,d);
    float r=d*(1.+(n.g-.5)*1.1*away)/${FOOT.toFixed(3)};
    float e=pow(1./(1.+r*r),1.7)*.55+exp(-r*1.9)*.45;
    // Crags, but never one that rivals the summit: the summit's height is the number.
    h+=uP[i].z*mix(e,min(e*(1.+(n.r-.45)*1.7),max(e,.68)),away);
  }
  // Level at the rim, so the dial is a true circle.
  h*=1.-smoothstep(.84,1.,length(p));
  for(int i=0;i<4;i++){
    if(uW[i].w<=0.)continue;
    float d=(distance(p,uW[i].xy)-uW[i].z)/.035;
    h+=exp(-d*d)*.03*uW[i].w;
  }
  return h;
}`;

const LAND_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aP;
uniform mat4 uM;
${LAND}
out vec3 vP;
void main(){vP=vec3(aP.x,land(aP),aP.y);gl_Position=uM*vec4(vP,1.);}`;

const LAND_FS = `#version 300 es
precision highp float;
${LAND}
uniform vec3 uC[${MAX_NAMES}];
uniform vec3 uEye;
uniform float uSweep;
in vec3 vP;
out vec4 o;
const vec3 HAWK=vec3(1.,.36,.13);
const float TAU=6.2831853;
float hair(float v,float w){float f=fwidth(v);return (1.-smoothstep(w-.5,w+.7,abs(fract(v-.5)-.5)/f))*(1.-smoothstep(.22,.5,f));}
void main(){
  vec2 p=vP.xz;
  float e=.006;
  float h=land(p);
  vec3 N=normalize(vec3(h-land(p+vec2(e,0.)),e,h-land(p+vec2(0.,e))));
  vec3 V=normalize(uEye-vP);
  // Whose mountain is this? Colors run into each other in the valleys.
  vec3 c=vec3(0.);float w=1e-4;float lit=0.;float tall=.001;
  for(int i=0;i<${MAX_NAMES};i++){
    if(uP[i].z<=0.)continue;
    float r=distance(p,uP[i].xy)/${FOOT.toFixed(3)};
    float k=pow(1./(1.+r*r),2.);
    c+=uC[i]*k;w+=k;lit+=uP[i].w*k;tall+=uP[i].z*k;
  }
  c/=w;
  float own=smoothstep(.02,.3,w);
  float up=smoothstep(.015,.62,h);
  float rad=length(p);
  // Rock: nearly black, one cold light from behind, one soft light in front.
  float key=max(0.,dot(N,normalize(vec3(-.55,.5,-.75))));
  float fill=max(0.,dot(N,normalize(vec3(.5,.55,.8))));
  float rim=pow(1.-max(0.,dot(N,V)),3.);
  vec3 rock=vec3(.003,.004,.006)+(vec3(.040,.050,.072)*key+vec3(.014,.016,.022)*fill)*(.16+.84*smoothstep(.01,.2,h));
  rock+=c*own*(key*.10+fill*.035+rim*.16)*(.35+up);
  // Height lines, like a map, brighter toward the top.
  float q=h*46.;
  float line=hair(q,.25)*smoothstep(.022,.05,h);
  float major=hair(q/5.,.55)*smoothstep(.05,.09,h);
  vec3 hot=mix(c,vec3(1.),smoothstep(.45,1.,h/max(tall/w,.05))*.55);
  vec3 glow=hot*(line*(.10+.55*up)+major*(.28+1.1*up))*own;
  glow+=c*own*pow(clamp(h/max(tall/w,.05),0.,1.),5.)*(.35+lit*.8)*(.3+up);
  // The plain: a fine survey grid that fades into the distance.
  vec2 g=p*10.;
  float grid=max(hair(g.x,.1),hair(g.y,.1))*(1.-own)*.055;
  glow+=vec3(.55,.66,.85)*grid*(1.-smoothstep(1.,2.6,rad));
  // The dial.
  float ang=atan(p.y,p.x);
  float fr=fwidth(rad);
  float ring=1.-smoothstep(.4,1.5,abs(rad-1.02)/fr);
  ring+=.35*(1.-smoothstep(.3,1.3,abs(rad-.35)/fr));
  float st=abs(fract(ang/TAU*120.-.5)-.5)/120.*TAU*rad;
  float big=abs(fract(ang/TAU*24.-.5)-.5)/24.*TAU*rad;
  float tick=(1.-smoothstep(.3,1.3,st/fr))*step(1.035,rad)*step(rad,1.06)*.5+(1.-smoothstep(.5,1.5,big/fr))*step(1.035,rad)*step(rad,1.085);
  float behind=mod(uSweep-ang,TAU);
  float near=exp(-behind*2.4);
  glow+=mix(vec3(.5,.56,.68),HAWK*2.,near)*(ring*.28+tick*.45);
  // The sweep lies on the land, so it climbs whatever it crosses.
  float inside=1.-smoothstep(.985,1.03,rad);
  float side=min(behind,TAU-behind);
  float off=side<1.5?rad*sin(side):9.;
  float beam=1.-smoothstep(.0,max(fr*1.6,.004),off);
  glow+=inside*smoothstep(.02,.3,rad)*(vec3(1.,.62,.38)*beam*2.6+HAWK*exp(-off*46.)*.5+HAWK*exp(-behind*2.6)*(.05+key*.3+line*.35));
  for(int i=0;i<4;i++){
    if(uW[i].w<=0.)continue;
    float d=abs(distance(p,uW[i].xy)-uW[i].z);
    glow+=vec3(.9,.95,1.)*exp(-d*70.)*uW[i].w*.9;
  }
  vec3 col=rock+glow;
  float far=smoothstep(1.1,2.9,rad);
  o=vec4(mix(col,vec3(.0),far),1.);
}`;

/** Sparks of money running uphill. A busier name gets more of them, and they climb faster. */
const SPARK_VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 aS;
uniform mat4 uM;
uniform float uPx;
uniform vec3 uC[${MAX_NAMES}];
${LAND}
out vec4 vC;
void main(){
  int i=int(aS.x);
  float H=uP[i].z;
  float k=fract(aS.y+uTime*(.05+H*.16)*(.6+aS.w*.8));
  float r=mix(.44,.0,pow(k,.8));
  float a=aS.z*6.2831853+k*1.3;
  vec2 p=uP[i].xy+vec2(cos(a),sin(a))*r;
  float y=land(p)+.006;
  gl_Position=uM*vec4(p.x,y,p.y,1.);
  float show=step(aS.w,.12+H*1.5)*smoothstep(0.,.25,k)*(1.-smoothstep(.93,1.,k))*step(.001,H);
  gl_PointSize=uPx*(1.4+aS.w*1.6)*show/gl_Position.w*3.;
  vC=vec4(mix(uC[i],vec3(1.),.35+k*.4),show);
}`;
const SPARK_FS = `#version 300 es
precision highp float;
in vec4 vC;out vec4 o;
void main(){float d=length(gl_PointCoord-.5)*2.;float a=max(0.,1.-d);o=vec4(vC.rgb*a*a*vC.a*1.5,0.);}`;

/** A column of light standing on a name with a live play. */
const BEAM_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aP;
uniform mat4 uM;uniform vec3 uAt;uniform vec3 uSide;uniform float uTall;
out vec2 vU;
void main(){vU=aP;gl_Position=uM*vec4(uAt+uSide*aP.x*.05+vec3(0.,aP.y*uTall,0.),1.);}`;
const BEAM_FS = `#version 300 es
precision highp float;
in vec2 vU;out vec4 o;
void main(){float x=abs(vU.x);float a=(exp(-x*9.)*.8+exp(-x*40.)*2.2)*(1.-vU.y)*(1.-smoothstep(.7,1.,x));o=vec4(vec3(1.,.4,.15)*a,0.);}`;

const QUAD_VS = `#version 300 es
layout(location=0) in vec2 aP;out vec2 vU;void main(){vU=aP*.5+.5;gl_Position=vec4(aP,0.,1.);}`;
const DOWN_FS = `#version 300 es
precision highp float;
uniform sampler2D uT;uniform vec2 uE;uniform float uCut;in vec2 vU;out vec4 o;
void main(){
  vec3 c=texture(uT,vU).rgb*4.;
  c+=texture(uT,vU+uE).rgb+texture(uT,vU-uE).rgb+texture(uT,vU+vec2(uE.x,-uE.y)).rgb+texture(uT,vU+vec2(-uE.x,uE.y)).rgb;
  c/=8.;
  float l=max(c.r,max(c.g,c.b));
  o=vec4(uCut>0.?c*smoothstep(uCut,uCut*3.,l):c,1.);
}`;
const UP_FS = `#version 300 es
precision highp float;
uniform sampler2D uT;uniform vec2 uE;in vec2 vU;out vec4 o;
void main(){
  vec3 c=texture(uT,vU+vec2(-uE.x*2.,0.)).rgb+texture(uT,vU+vec2(uE.x*2.,0.)).rgb+texture(uT,vU+vec2(0.,uE.y*2.)).rgb+texture(uT,vU+vec2(0.,-uE.y*2.)).rgb;
  c+=(texture(uT,vU+uE).rgb+texture(uT,vU-uE).rgb+texture(uT,vU+vec2(uE.x,-uE.y)).rgb+texture(uT,vU+vec2(-uE.x,uE.y)).rgb)*2.;
  o=vec4(c/12.,1.);
}`;
const LAST_FS = `#version 300 es
precision highp float;
uniform sampler2D uT;uniform sampler2D uB;uniform float uTime;in vec2 vU;out vec4 o;
void main(){
  vec3 c=texture(uT,vU).rgb+texture(uB,vU).rgb*.85;
  c=c*(1.+c*.12)/(1.+c*.55);
  c=pow(c,vec3(1./1.9));
  // A grain of noise, so dark slopes don't show bands.
  c+=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233))+mod(uTime,7.))*43758.5453)-.5)/255.;
  o=vec4(c,1.);
}`;

type Mat = Float32Array;
function view(s: Scene, aspect: number): { m: Mat; eye: Vec3; side: Vec3 } {
  const cp = Math.cos(s.pitch);
  const f: Vec3 = [-Math.sin(s.yaw) * cp, -Math.sin(s.pitch), -Math.cos(s.yaw) * cp];
  const r: Vec3 = [Math.cos(s.yaw), 0, -Math.sin(s.yaw)];
  const u: Vec3 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const eye: Vec3 = [s.target[0] - f[0] * s.dist, s.target[1] - f[1] * s.dist, s.target[2] - f[2] * s.dist];
  const dot = (a: Vec3) => a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2];
  const near = 0.1;
  const far = 14;
  const A = (far + near) / (near - far);
  const B = (2 * far * near) / (near - far);
  const fx = s.lens / aspect;
  const fy = s.lens;
  const m = new Float32Array(16);
  for (let i = 0; i < 3; i++) {
    m[i * 4] = fx * r[i] + s.shift[0] * f[i];
    m[i * 4 + 1] = fy * u[i] + s.shift[1] * f[i];
    m[i * 4 + 2] = -A * f[i];
    m[i * 4 + 3] = f[i];
  }
  m[12] = -fx * dot(r) - s.shift[0] * dot(f);
  m[13] = -fy * dot(u) - s.shift[1] * dot(f);
  m[14] = A * dot(f) + B;
  m[15] = -dot(f);
  return { m, eye, side: r };
}

export type Terrain = {
  size: (w: number, h: number) => void;
  draw: (s: Scene) => void;
  /** Where a point on the land lands on the canvas, as 0-1 from the top left, for the last frame drawn. */
  place: (x: number, y: number, z: number) => [number, number];
  dispose: () => void;
};

/** Null when this computer can't draw it; the caller then shows the flat radar. */
export function createTerrain(cv: HTMLCanvasElement): Terrain | null {
  const gl = cv.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance", failIfMajorPerformanceCaveat: true });
  if (!gl || !gl.getExtension("EXT_color_buffer_float")) return null;

  const program = (vs: string, fs: string) => {
    const p = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      gl.attachShader(p, sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) console.warn("[flow-terrain]", gl.getShaderInfoLog(sh));
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
    const at = new Map<string, WebGLUniformLocation | null>();
    return { p, u: (n: string) => (at.has(n) ? at.get(n)! : (at.set(n, gl.getUniformLocation(p, n)), at.get(n)!)) };
  };
  const landP = program(LAND_VS, LAND_FS);
  const sparkP = program(SPARK_VS, SPARK_FS);
  const beamP = program(BEAM_VS, BEAM_FS);
  const downP = program(QUAD_VS, DOWN_FS);
  const upP = program(QUAD_VS, UP_FS);
  const lastP = program(QUAD_VS, LAST_FS);
  if (!landP || !sparkP || !beamP || !downP || !upP || !lastP) return null;

  const mesh = (data: Float32Array, size: number, index?: Uint32Array) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, size, gl.FLOAT, false, 0, 0);
    if (index) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    }
    gl.bindVertexArray(null);
    return vao;
  };
  // The land: fine where the mountains are, coarse out on the plain.
  const N = 420;
  const ease = (t: number) => 1.15 * t + 2.45 * t ** 7;
  const pts = new Float32Array((N + 1) * (N + 1) * 2);
  const idx = new Uint32Array(N * N * 6);
  for (let j = 0, k = 0; j <= N; j++) for (let i = 0; i <= N; i++, k += 2) {
    pts[k] = ease((i / N) * 2 - 1);
    pts[k + 1] = ease((j / N) * 2 - 1);
  }
  for (let j = 0, k = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const a = j * (N + 1) + i;
    for (const v of [a, a + N + 1, a + 1, a + 1, a + N + 1, a + N + 2]) idx[k++] = v;
  }
  const landM = mesh(pts, 2, idx);
  const SPARKS = 2400;
  const seeds = new Float32Array(SPARKS * 4);
  for (let i = 0; i < SPARKS; i++) seeds.set([i % MAX_NAMES, Math.random(), Math.random(), Math.random()], i * 4);
  const sparkM = mesh(seeds, 4);
  const beamM = mesh(new Float32Array([-1, 0, 1, 0, -1, 1, 1, 1]), 2);
  const quadM = mesh(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 2);

  const noise = makeNoise();
  const noiseT = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, noiseT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, NOISE, NOISE, 0, gl.RG, gl.FLOAT, noise);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  type Buf = { f: WebGLFramebuffer; t: WebGLTexture; w: number; h: number };
  let W = 0;
  let H = 0;
  let msF: WebGLFramebuffer | null = null;
  let msC: WebGLRenderbuffer | null = null;
  let msD: WebGLRenderbuffer | null = null;
  let chain: Buf[] = [];
  const drop = () => {
    gl.deleteFramebuffer(msF);
    gl.deleteRenderbuffer(msC);
    gl.deleteRenderbuffer(msD);
    for (const b of chain) {
      gl.deleteFramebuffer(b.f);
      gl.deleteTexture(b.t);
    }
    chain = [];
  };
  const buffer = (w: number, h: number): Buf => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    const f = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { f, t, w, h };
  };

  let mat: Mat = new Float32Array(16);
  const P = new Float32Array(MAX_NAMES * 4);
  const C = new Float32Array(MAX_NAMES * 3);
  const Wv = new Float32Array(16);

  return {
    size(w, h) {
      if (w === W && h === H) return;
      W = cv.width = w;
      H = cv.height = h;
      drop();
      const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number);
      msF = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, msF);
      const store = (fmt: number, at: number) => {
        const rb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, fmt, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, rb);
        return rb;
      };
      msC = store(gl.RGBA16F, gl.COLOR_ATTACHMENT0);
      msD = store(gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT);
      for (let i = 0; i < 6; i++) chain.push(buffer(Math.max(1, w >> i), Math.max(1, h >> i)));
    },
    draw(s) {
      if (!chain.length) return;
      const v = view(s, W / H);
      mat = v.m;
      P.fill(0);
      Wv.fill(0);
      s.summits.slice(0, MAX_NAMES).forEach((k, i) => {
        P.set([k.x, k.z, k.h, k.lit], i * 4);
        C.set(k.color, i * 3);
      });
      s.waves.slice(0, 4).forEach((k, i) => Wv.set(k, i * 4));
      const common = (p: { p: WebGLProgram; u: (n: string) => WebGLUniformLocation | null }) => {
        gl.useProgram(p.p);
        gl.uniformMatrix4fv(p.u("uM"), false, mat);
        gl.uniform4fv(p.u("uP"), P);
        gl.uniform4fv(p.u("uW"), Wv);
        gl.uniform3fv(p.u("uC"), C);
        gl.uniform1f(p.u("uTime"), s.time);
        gl.uniform1i(p.u("uNoise"), 0);
      };
      gl.bindFramebuffer(gl.FRAMEBUFFER, msF);
      gl.viewport(0, 0, W, H);
      gl.clearColor(0, 0, 0, 1);
      gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, noiseT);
      common(landP);
      gl.uniform3fv(landP.u("uEye"), v.eye);
      gl.uniform1f(landP.u("uSweep"), s.sweep);
      gl.bindVertexArray(landM);
      gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_INT, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.depthMask(false);
      common(sparkP);
      gl.uniform1f(sparkP.u("uPx"), H / 900);
      gl.bindVertexArray(sparkM);
      gl.drawArrays(gl.POINTS, 0, SPARKS);
      gl.useProgram(beamP.p);
      gl.uniformMatrix4fv(beamP.u("uM"), false, mat);
      gl.uniform3fv(beamP.u("uSide"), v.side);
      gl.uniform1f(beamP.u("uTall"), 0.75);
      gl.bindVertexArray(beamM);
      for (const k of s.summits) {
        if (!k.live) continue;
        gl.uniform3f(beamP.u("uAt"), k.x, k.h * 0.97, k.z);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);

      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, msF);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, chain[0].f);
      gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);

      gl.bindVertexArray(quadM);
      const pass = (to: Buf | null, from: Buf, p: typeof downP) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, to ? to.f : null);
        gl.viewport(0, 0, to ? to.w : W, to ? to.h : H);
        gl.bindTexture(gl.TEXTURE_2D, from.t);
        gl.uniform2f(p.u("uE"), 0.5 / (to ? to.w : W), 0.5 / (to ? to.h : H));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };
      gl.useProgram(downP.p);
      for (let i = 1; i < chain.length; i++) {
        gl.uniform1f(downP.u("uCut"), i === 1 ? 0.16 : 0);
        pass(chain[i], chain[i - 1], downP);
      }
      gl.useProgram(upP.p);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      for (let i = chain.length - 1; i > 1; i--) pass(chain[i - 1], chain[i], upP);
      gl.disable(gl.BLEND);
      gl.useProgram(lastP.p);
      gl.uniform1i(lastP.u("uT"), 0);
      gl.uniform1i(lastP.u("uB"), 1);
      gl.uniform1f(lastP.u("uTime"), s.time);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, chain[1].t);
      gl.activeTexture(gl.TEXTURE0);
      pass(null, chain[0], lastP);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
    },
    place(x, y, z) {
      const w = mat[3] * x + mat[7] * y + mat[11] * z + mat[15];
      const cx = (mat[0] * x + mat[4] * y + mat[8] * z + mat[12]) / w;
      const cy = (mat[1] * x + mat[5] * y + mat[9] * z + mat[13]) / w;
      return [cx * 0.5 + 0.5, 0.5 - cy * 0.5];
    },
    dispose() {
      drop();
      for (const p of [landP, sparkP, beamP, downP, upP, lastP]) gl.deleteProgram(p.p);
      gl.deleteTexture(noiseT);
      for (const m of [landM, sparkM, beamM, quadM]) gl.deleteVertexArray(m);
    },
  };
}
