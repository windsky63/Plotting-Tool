// A small Canvas-compatible path backend for the annotation renderer. It emits
// PDF paths, including glyph outlines, and never creates page-sized bitmaps.
const fontUrl = `${process.env.PUBLIC_URL || '.'}/fonts/NotoSansSC-VF.ttf`;
let fontPromise;

export function loadVectorAnnotationFont() {
  if (!fontPromise) {
    fontPromise = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60000);
      try {
        const [response, fontkit] = await Promise.all([
          fetch(fontUrl, { signal: controller.signal }), import('@pdf-lib/fontkit')
        ]);
        if (!response.ok) throw new Error(`字体下载失败 (${response.status})`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const base = (fontkit.default || fontkit).create(bytes);
        return base.getVariation ? base.getVariation({ wght: 500 }) : base;
      } finally { clearTimeout(timer); }
    })().catch(error => {
      fontPromise = null;
      throw new Error(`矢量字体加载失败，请重试或选择图片标注版：${error.message}`);
    });
  }
  return fontPromise;
}

const number = value => {
  if (!Number.isFinite(value)) throw new Error('标注包含无效坐标');
  return String(Number(value.toFixed(6)));
};
const multiply = (a, b) => [
  a[0]*b[0]+a[2]*b[1], a[1]*b[0]+a[3]*b[1],
  a[0]*b[2]+a[2]*b[3], a[1]*b[2]+a[3]*b[3],
  a[0]*b[4]+a[2]*b[5]+a[4], a[1]*b[4]+a[3]*b[5]+a[5]
];
const color = value => {
  if (value === 'transparent') return [0,0,0,0];
  const hex = /^#([\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.exec(value);
  if (hex) {
    const v = hex[1].length === 3 ? [...hex[1]].map(c=>c+c).join('') : hex[1];
    return [0,2,4].map(i=>parseInt(v.slice(i,i+2),16)/255).concat(v.length===8?parseInt(v.slice(6),16)/255:1);
  }
  const rgba = /^rgba?\(([^)]+)\)$/i.exec(value);
  if (rgba) {
    const v = rgba[1].split(',').map(Number);
    if (v.length===3 || v.length===4) return v.slice(0,3).map(n=>n/255).concat(v[3]??1);
  }
  const named = { red:[1,0,0,1], black:[0,0,0,1], white:[1,1,1,1] };
  if (named[value]) return named[value];
  throw new Error(`矢量导出不支持颜色 ${value}，请使用图片标注版`);
};

export function createVectorAnnotationCanvas(font, exportBox, pdfLib) {
  const canvas = { isPdfVectorCanvas:true };
  let canvasWidth=1,canvasHeight=1;
  Object.defineProperties(canvas, {
    width:{get:()=>canvasWidth,set:v=>{canvasWidth=Math.max(0,Math.floor(v));}},
    height:{get:()=>canvasHeight,set:v=>{canvasHeight=Math.max(0,Math.floor(v));}}
  });
  let state = { matrix:[1,0,0,1,0,0], fillStyle:'#000000',strokeStyle:'#000000',
    lineWidth:1,lineCap:'butt',lineJoin:'miter',font:'10px sans-serif',textAlign:'start',textBaseline:'alphabetic' };
  const stack = [], output = [], paints = [];
  let path = [], current = null;
  const point = (x,y) => [state.matrix[0]*x+state.matrix[2]*y+state.matrix[4],
    state.matrix[1]*x+state.matrix[3]*y+state.matrix[5]];
  const move = (x,y) => { current=[x,y];path.push(`${point(x,y).map(number).join(' ')} m`); };
  const line = (x,y) => { current=[x,y];path.push(`${point(x,y).map(number).join(' ')} l`); };
  const curve = (x1,y1,x2,y2,x,y) => {
    path.push(`${[...point(x1,y1),...point(x2,y2),...point(x,y)].map(number).join(' ')} c`);current=[x,y];
  };
  const paint = stroke => {
    const [r,g,b,alpha] = color(stroke?state.strokeStyle:state.fillStyle);
    if (!path.length || alpha===0) return;
    const commands = ['q'];
    if (alpha<1) { const id=paints.push(alpha)-1;commands.push(`/LuotuAlpha${id} gs`); }
    commands.push(`${[r,g,b].map(number).join(' ')} ${stroke?'RG':'rg'}`);
    if (stroke) {
      commands.push(`${number(state.lineWidth*Math.hypot(state.matrix[0],state.matrix[1]))} w`,
        `${{butt:0,round:1,square:2}[state.lineCap]??0} J`,
        `${{miter:0,round:1,bevel:2}[state.lineJoin]??0} j`);
    }
    output.push(...commands,...path,stroke?'S':'f','Q');
  };
  const textRun = text => {
    const textValue = String(text);
    const size = Number(/([\d.]+)px/.exec(state.font)?.[1] || 10);
    const run = font.layout(textValue);
    if (run.glyphs.some(g=>g.id===0)) throw new Error(`矢量字体不支持文字“${textValue}”，请使用图片标注版`);
    return { run, scale:size/font.unitsPerEm };
  };
  const metrics = text => {
    const {run,scale} = textRun(text);
    let x=0, ascent=0, descent=0;
    run.glyphs.forEach((glyph,i)=>{
      const pos=run.positions[i];
      ascent=Math.max(ascent,(glyph.bbox.maxY+pos.yOffset)*scale);
      descent=Math.max(descent,-(glyph.bbox.minY+pos.yOffset)*scale);
      x+=pos.xAdvance*scale;
    });
    return {width:x,actualBoundingBoxAscent:ascent,actualBoundingBoxDescent:descent};
  };
  const context = {
    save() { stack.push({...state,matrix:[...state.matrix]}); },
    restore() { if (stack.length) state=stack.pop(); },
    scale(x,y) { state.matrix=multiply(state.matrix,[x,0,0,y,0,0]); },
    translate(x,y) { state.matrix=multiply(state.matrix,[1,0,0,1,x,y]); },
    rotate(a) { state.matrix=multiply(state.matrix,[Math.cos(a),Math.sin(a),-Math.sin(a),Math.cos(a),0,0]); },
    beginPath() { path=[];current=null; },moveTo:move,lineTo:line,
    closePath() { path.push('h'); },
    rect(x,y,w,h) { move(x,y);line(x+w,y);line(x+w,y+h);line(x,y+h);path.push('h'); },
    arc(x,y,r,start,end,anticlockwise=false) {
      let delta=end-start;
      if (!anticlockwise) delta=delta>=2*Math.PI?2*Math.PI:((delta%(2*Math.PI))+2*Math.PI)%(2*Math.PI);
      else delta=delta<=-2*Math.PI?-2*Math.PI:-(((-delta%(2*Math.PI))+2*Math.PI)%(2*Math.PI));
      const sx=x+r*Math.cos(start),sy=y+r*Math.sin(start);
      if (current) line(sx,sy);else move(sx,sy);
      const count=Math.max(1,Math.ceil(Math.abs(delta)/(Math.PI/2)));
      for(let i=0;i<count;i++) {
        const a=start+delta*i/count,b=start+delta*(i+1)/count,k=4/3*Math.tan((b-a)/4);
        curve(x+r*(Math.cos(a)-k*Math.sin(a)),y+r*(Math.sin(a)+k*Math.cos(a)),
          x+r*(Math.cos(b)+k*Math.sin(b)),y+r*(Math.sin(b)-k*Math.cos(b)),x+r*Math.cos(b),y+r*Math.sin(b));
      }
    },
    fill() { paint(false); },stroke() { paint(true); },measureText:metrics,
    fillText(text,x,y) {
      const {run,scale}=textRun(text),m=metrics(text);
      if (state.textAlign==='center') x-=m.width/2;
      else if (state.textAlign==='right' || state.textAlign==='end') x-=m.width;
      if (state.textBaseline==='middle') y+=(font.ascent+font.descent)*scale/2;
      else if (state.textBaseline==='top') y+=font.ascent*scale;
      else if (state.textBaseline==='bottom') y+=font.descent*scale;
      // fillText must not replace the current shape path (Canvas semantics).
      const savedPath=path,savedPoint=current;path=[];current=null;
      let advance=0;
      run.glyphs.forEach((glyph,i)=>{
        const p=run.positions[i],gx=x+(advance+p.xOffset)*scale,gy=y-p.yOffset*scale;
        const xy=(a,b)=>[gx+a*scale,gy-b*scale];
        glyph.path.commands.forEach(({command,args})=>{
          if(command==='moveTo')move(...xy(...args));
          else if(command==='lineTo')line(...xy(...args));
          else if(command==='bezierCurveTo')curve(...xy(args[0],args[1]),...xy(args[2],args[3]),...xy(args[4],args[5]));
          else if(command==='quadraticCurveTo') {
            const [cx,cy]=xy(args[0],args[1]),[ex,ey]=xy(args[2],args[3]);
            const [px,py]=current;
            curve(px+2/3*(cx-px),py+2/3*(cy-py),ex+2/3*(cx-ex),ey+2/3*(cy-ey),ex,ey);
          } else if(command==='closePath')path.push('h');
          else throw new Error(`不支持字体路径 ${command}`);
        });
        advance+=p.xAdvance;
      });
      paint(false);path=savedPath;current=savedPoint;
    }
  };
  Object.keys(state).filter(k=>k!=='matrix').forEach(key=>Object.defineProperty(context,key,{
    get:()=>state[key],set:value=>{state[key]=value;}
  }));
  canvas.getContext=()=>context;
  canvas.appendToPage=page=>{
    if (stack.length) throw new Error('标注绘图状态未闭合');
    const names=paints.map(alpha=>page.node.newExtGState('LuotuAlpha',page.doc.context.obj({Type:'ExtGState',ca:alpha,CA:alpha})));
    const commands=output.map(s=>s.replace(/\/LuotuAlpha(\d+) gs/g,(_,id)=>`${names[Number(id)]} gs`));
    // Match Canvas clipping at the image edges and the image's original mapping.
    const prefix=`q\n${[exportBox.width/canvas.width,0,0,-exportBox.height/canvas.height,exportBox.x,exportBox.y+exportBox.height].map(number).join(' ')} cm\n0 0 ${canvas.width} ${canvas.height} re W n\n`;
    const stream=page.doc.context.flateStream(prefix+commands.join('\n')+'\nQ\n');
    page.node.normalize();
    page.node.wrapContentStreams(page.doc.context.getPushGraphicsStateContentStream(),page.doc.context.getPopGraphicsStateContentStream());
    page.node.addContentStream(page.doc.context.register(stream));
    // Release the per-page operator list once the stream is compressed.
    output.length=0;path=[];paints.length=0;
  };
  return canvas;
}
