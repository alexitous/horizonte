// Shaders GLSL ES 3.0.
// La escena es un trazador de rayos de geodésicas nulas en la métrica de Schwarzschild
// (unidades: radio de Schwarzschild rs = 1). La trayectoria del fotón obedece a
//   d²x/dλ² = -3/2 · h² · x / r⁵
// que reproduce exactamente la ecuación de Binet u'' + u = (3/2) rs u² de la relatividad general.

export const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos,0.,1.); }`;

export const SCENE = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec2  uRes;
uniform float uTime;
uniform float uDiskTime;
uniform vec3  uCamPos;
uniform mat3  uCamRot;
uniform float uTanFov;
uniform vec2  uShift;
uniform float uLensing;
uniform float uDoppler;
uniform float uCamR;
uniform float uDiskGain;
uniform int   uSteps;

const float RIN  = 3.0;   // órbita circular estable más interna (ISCO = 3 rs)
const float ROUT = 15.0;

// ---------- ruido ----------
float hash13(vec3 p){ p = fract(p*0.1031); p += dot(p, p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float noise(vec3 x){
  vec3 i = floor(x), f = fract(x);
  f = f*f*(3.0-2.0*f);
  return mix(mix(mix(hash13(i+vec3(0,0,0)),hash13(i+vec3(1,0,0)),f.x),
                 mix(hash13(i+vec3(0,1,0)),hash13(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(hash13(i+vec3(0,0,1)),hash13(i+vec3(1,0,1)),f.x),
                 mix(hash13(i+vec3(0,1,1)),hash13(i+vec3(1,1,1)),f.x),f.y),f.z);
}
float fbm(vec3 p){
  float a = 0.5, s = 0.0;
  for(int i=0;i<5;i++){ s += a*noise(p); p = p*2.03 + vec3(1.7,9.2,3.1); a *= 0.5; }
  return s;
}
float fbm3(vec3 p){
  float a = 0.5, s = 0.0;
  for(int i=0;i<3;i++){ s += a*noise(p); p = p*2.1 + vec3(5.3,1.3,7.7); a *= 0.5; }
  return s;
}

// ---------- cuerpo negro (aprox. de Tanner Helland) ----------
vec3 blackbody(float k){
  float t = clamp(k, 1000.0, 40000.0)/100.0;
  vec3 c;
  c.r = t <= 66.0 ? 1.0 : 1.29293618606*pow(t-60.0, -0.1332047592);
  c.g = t <= 66.0 ? 0.39008157876*log(t) - 0.63184144378 : 1.12989086089*pow(t-60.0, -0.0755148492);
  c.b = t >= 66.0 ? 1.0 : (t <= 19.0 ? 0.0 : 0.54320678911*log(t-10.0) - 1.19625408914);
  return clamp(c, 0.0, 1.0);
}

// ---------- cielo de fondo ----------
vec3 starLayer(vec3 d, float scale, float keep, float gain){
  vec3 p = d*scale;
  vec3 id = floor(p), f = fract(p);
  float h = hash13(id);
  if(h > keep) return vec3(0.0);
  vec3 c = vec3(hash13(id+1.31), hash13(id+7.17), hash13(id+3.73))*0.7+0.15;
  float dd = dot(f-c, f-c);
  float m = pow(hash13(id+11.7), 6.0);
  float tw = 0.75 + 0.25*sin(uTime*(1.0+3.0*h) + h*40.0);
  return blackbody(2600.0 + 9000.0*hash13(id+5.5)) * exp(-dd*70.0) * (0.15 + 3.5*m) * gain * tw;
}

vec3 sky(vec3 d, float sk){
  vec3 col = vec3(0.0);
  col += (starLayer(d, 90.0,  0.10, 1.4)
       + starLayer(d, 190.0, 0.12, 0.8)
       + starLayer(d, 420.0, 0.16, 0.45)) * sk;
  // banda galáctica
  vec3 n = normalize(vec3(0.35, 1.0, -0.25));
  float b = dot(d, n);
  float band = exp(-b*b*9.0);
  float neb  = fbm(d*3.5 + 2.0);
  float dust = smoothstep(0.42, 0.75, fbm(d*7.0 + 11.0));
  vec3 milky = mix(vec3(0.55,0.42,0.33), vec3(0.32,0.38,0.55), neb) * band * (0.35 + 0.9*neb);
  milky *= 1.0 - 0.8*dust*band;
  col += milky * 0.085;
  // nebulosa tenue
  col += vec3(0.30,0.10,0.07) * pow(fbm(d*1.8+7.0), 3.0) * 0.12;
  return col;
}

// ---------- disco de acreción ----------
float diskPattern(float rr, float ang, float seed){
  vec3 q = vec3(log(rr)*7.0, cos(ang)*2.6, sin(ang)*2.6) + vec3(seed*3.17, seed*1.3, 0.0);
  float n = fbm(q + vec3(0.0, 0.0, seed));
  float fil = fbm3(vec3(log(rr)*30.0, cos(ang)*0.9 + seed, sin(ang)*0.9));
  return n*0.75 + fil*0.45;
}

vec4 disk(vec3 hp, float rr, vec3 rayDir, float order){
  float ang = atan(hp.z, hp.x);
  float omega = pow(rr, -1.5) * 2.4;          // Kepler: ω ∝ r^(-3/2)
  // flujo con fundido cruzado para evitar que la cizalla diferencial lo deshaga en rayas
  float T = 7.0;
  float ph = uDiskTime / T;
  float f1 = fract(ph), f2 = fract(ph + 0.5);
  float w1 = 1.0 - abs(2.0*f1 - 1.0);
  float n1 = diskPattern(rr, ang - omega*f1*T, floor(ph));
  float n2 = diskPattern(rr, ang - omega*f2*T, floor(ph + 0.5) + 0.5);
  float n = mix(n2, n1, w1);
  // las imágenes de orden alto son anillos finísimos: usar el brillo medio evita el aliasing
  n = mix(n, 0.62, smoothstep(1.0, 2.0, order));

  float dens = smoothstep(0.35, 1.0, n);
  float inner = smoothstep(RIN, RIN + 0.35, rr);
  float outer = 1.0 - smoothstep(ROUT*0.55, ROUT, rr);
  dens *= inner * outer;

  // Doppler relativista + corrimiento gravitatorio
  float beta = min(sqrt(0.5/(rr - 1.0)), 0.7);
  vec3 vdir = normalize(vec3(-hp.z, 0.0, hp.x));
  float cosT = dot(vdir, -rayDir);
  float gam = inversesqrt(1.0 - beta*beta);
  float D = 1.0/(gam*(1.0 - beta*cosT));
  float gg = sqrt(1.0 - 1.0/rr) / sqrt(max(1.0 - 1.0/uCamR, 0.004));
  float g = mix(1.0, D, uDoppler) * mix(1.0, gg, uLensing);
  g = clamp(g, 0.05, 8.0);

  float Temp = 5600.0 * pow(RIN/rr, 0.75);
  vec3 c = blackbody(Temp * g);
  float I = pow(RIN/rr, 1.6) * g*g*g*g;
  I *= 0.55 + 1.6*n*n;
  // borde interior más caliente
  I *= 1.0 + 2.5*exp(-(rr-RIN)*2.2);
  vec3 em = c * I * 1.7 * uDiskGain;
  float a = clamp(dens*1.15, 0.0, 1.0);
  return vec4(em, a);
}

void main(){
  vec2 uv = (gl_FragCoord.xy - 0.5*uRes)/uRes.y;
  uv -= uShift;
  vec3 dir = normalize(uCamRot * vec3(uv*2.0*uTanFov, 1.0));

  vec3 p = uCamPos;
  vec3 v = dir;
  vec3 hv = cross(p, v);
  float h2 = dot(hv, hv);

  vec3 col = vec3(0.0);
  float alpha = 0.0;
  bool captured = false;
  float glow = 0.0;
  float minR = 1e3;
  float order = 0.0;

  for(int i=0; i<400; i++){
    if(i >= uSteps) break;
    float r = length(p);
    float dt = clamp(0.075*r, 0.012, 2.2);
    vec3 pOld = p;
    // integrador leapfrog (simpléctico)
    vec3 acc = -1.5*h2*p/pow(r, 5.0) * uLensing;
    v += acc*dt*0.5;
    p += v*dt;
    r = length(p);
    acc = -1.5*h2*p/pow(r, 5.0) * uLensing;
    v += acc*dt*0.5;

    // brillo tenue de la corona alrededor de la esfera de fotones
    glow += exp(-abs(r-1.5)*6.0) * dt * 0.0045;

    if(pOld.y*p.y < 0.0){
      float t = pOld.y/(pOld.y - p.y);
      vec3 hp = mix(pOld, p, t);
      float rr = length(hp.xz);
      if(rr > RIN && rr < ROUT){
        vec4 dc = disk(hp, rr, normalize(p - pOld), order);
        col += (1.0 - alpha) * dc.rgb * dc.a;
        alpha += (1.0 - alpha) * dc.a;
        if(alpha > 0.995) break;
      }
      order += 1.0;
    }
    minR = min(minR, r);
    if(r < 1.0){ captured = true; break; }
    if(r > 90.0 && dot(p, v) > 0.0) break;
  }
  if(!captured && alpha < 0.995){
    col += (1.0 - alpha) * sky(normalize(v), mix(1.0, smoothstep(1.6, 2.8, minR), uLensing));
  }
  col += (1.0 - alpha) * vec3(1.0, 0.62, 0.35) * glow * uLensing * uDiskGain;
  fragColor = vec4(col, 1.0);
}`;

// ---------- bloom (filtros de muestreo descendente/ascendente estilo CoD:AW) ----------
export const DOWN = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv; out vec4 fragColor;
uniform sampler2D uTex; uniform vec2 uTexel; uniform float uFirst;
vec3 s(vec2 o){ return texture(uTex, vUv + o*uTexel).rgb; }
void main(){
  vec3 a=s(vec2(-2,2)), b=s(vec2(0,2)), c=s(vec2(2,2));
  vec3 d=s(vec2(-2,0)), e=s(vec2(0,0)), f=s(vec2(2,0));
  vec3 g=s(vec2(-2,-2)), h=s(vec2(0,-2)), i=s(vec2(2,-2));
  vec3 j=s(vec2(-1,1)), k=s(vec2(1,1)), l=s(vec2(-1,-1)), m=s(vec2(1,-1));
  vec3 col = e*0.125 + (a+c+g+i)*0.03125 + (b+d+f+h)*0.0625 + (j+k+l+m)*0.125;
  if(uFirst > 0.5){ // umbral suave en la primera pasada
    float br = max(col.r, max(col.g, col.b));
    col *= clamp((br - 0.25)/max(br, 1e-4), 0.0, 1.0) + 0.0;
    col = min(col, vec3(40.0));
  }
  fragColor = vec4(col, 1.0);
}`;

export const UP = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv; out vec4 fragColor;
uniform sampler2D uTex; uniform vec2 uTexel; uniform float uRadius;
vec3 s(vec2 o){ return texture(uTex, vUv + o*uTexel*uRadius).rgb; }
void main(){
  vec3 col = s(vec2(0,0))*4.0
    + (s(vec2(-1,0))+s(vec2(1,0))+s(vec2(0,-1))+s(vec2(0,1)))*2.0
    + (s(vec2(-1,-1))+s(vec2(1,-1))+s(vec2(-1,1))+s(vec2(1,1)));
  fragColor = vec4(col/16.0, 1.0);
}`;

export const COMPOSITE = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv; out vec4 fragColor;
uniform sampler2D uScene; uniform sampler2D uBloom;
uniform float uBloomK; uniform float uExposure; uniform float uTime;
uniform float uFade; uniform vec2 uRes; uniform float uAberr;

vec3 aces(vec3 x){
  const float a=2.51, b=0.03, c=2.43, d=0.59, e=0.14;
  return clamp((x*(a*x+b))/(x*(c*x+d)+e), 0.0, 1.0);
}
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }

void main(){
  vec2 c = vUv - 0.5;
  float r2 = dot(c, c);
  vec2 off = c * r2 * uAberr;
  vec3 sc;
  sc.r = texture(uScene, vUv - off).r;
  sc.g = texture(uScene, vUv).g;
  sc.b = texture(uScene, vUv + off).b;
  vec3 bl = texture(uBloom, vUv).rgb;
  vec3 col = sc + bl*uBloomK;
  col *= uExposure;
  col = aces(col);
  col *= 1.0 - smoothstep(0.25, 0.95, r2*1.6) * 0.55;   // viñeta
  col = pow(col, vec3(1.0/2.2));
  col += (hash(vUv*uRes + fract(uTime*7.13)*100.0) - 0.5) * 0.028; // grano
  col *= uFade;
  fragColor = vec4(col, 1.0);
}`;
