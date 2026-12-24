"""Render a vertical Short inside the pinned JIZURA renderer."""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
JIZURA_HTML = ROOT / "vendor" / "jizura" / "index.html"
JIZURA_VERSION = ROOT / "vendor" / "jizura" / "VERSION"
CHROME = Path("/usr/bin/google-chrome")

# Byosan follows the KAFKA SIGNAL light convention used by the full episode
# (config/design/byosan_video_system_v1.json): canvas #F7F5EF, ink #17233F,
# pastel primary/secondary/neutral fills, text always in the ink foreground.
# The HUD is off: its title slot falls back to "UNTITLED" when the Short
# project carries no title, so the Short never draws it.
THEMES = {
    "byosan_money": {
        "style": "paper",
        "title": "秒算マネー",
        "scheme": {
            "bg": "#F7F5EF", "fg": "#17233F", "sub": "#8FA1B3",
            "accent": "#7BA7E1", "accent2": "#B8A7E6", "ink": "#17233F",
            "dim": "#FFFFFF", "ghostA": "#7BA7E1", "ghostB": "#B8A7E6",
        },
        "fx": {"motion": 0.30, "glitch": 0, "chroma": 0, "decor": 0.24,
               "density": 0.28, "texture": 0.12, "flash": False, "onTwos": False,
               "koma": 0, "hud": "off", "bgSwitch": 0.08, "hideNo": True, "hideTime": True},
        "palette": {
            "banner_fill": "rgba(255,255,255,0.94)", "banner_stroke": "rgba(143,161,179,0.45)",
            "banner_accent": "#7BA7E1", "banner_ink": "#17233F", "banner_ink_stroke": "rgba(255,255,255,0.95)",
            "caption_metric": "#17233F", "caption_shadow": "rgba(23,35,63,0.18)",
            "deco_wave": "rgba(123,167,225,0.48)", "deco_bar": "rgba(184,167,230,0.40)",
            "deco_bar_low": "rgba(123,167,225,0.30)", "deco_base": "rgba(184,167,230,0.16)",
            "deco_rule": "rgba(143,161,179,0.30)",
        },
    },
    "humanity_observatory": {
        "style": "paper",
        "title": "雨晴はうの人類観測所",
        "scheme": {
            "bg": "#292323", "fg": "#FFF8EC", "sub": "#E7D9CA",
            "accent": "#F2A65A", "accent2": "#D66A4E", "ink": "#FFF8EC",
            "dim": "#403536", "ghostA": "#F2A65A", "ghostB": "#D66A4E",
        },
        "scheme_variants": [
            {"bg": "#292323", "dim": "#403536"},
            {"bg": "#332727", "dim": "#4B3735"},
            {"bg": "#382A28", "dim": "#533A35"},
            {"bg": "#2E2524", "dim": "#483330"},
        ],
        "fx": {"motion": 0.30, "glitch": 0, "chroma": 0.02, "decor": 0.18,
               "density": 0.24, "texture": 0.24, "flash": False, "onTwos": False,
               "koma": 0, "hud": "off", "bgSwitch": 1, "hideNo": True, "hideTime": True},
        "palette": {
            "banner_fill": "rgba(41,35,35,0.94)", "banner_stroke": "rgba(255,255,255,0.22)",
            "banner_accent": "#F2A65A", "banner_ink": "#FFF9E8", "banner_ink_stroke": "rgba(41,35,35,0.95)",
            "caption_metric": "#F2A65A", "caption_shadow": "rgba(0,0,0,0.65)",
        },
    },
    "yawa_archive": {
        "style": "noir",
        "title": "夜話アーカイブ",
        "scheme": {
            "bg": "#171A20", "fg": "#F4EBDD", "sub": "#D2C4B4",
            "accent": "#D9A875", "accent2": "#A8B7B8", "ink": "#F4EBDD",
            "dim": "#242932", "ghostA": "#D9A875", "ghostB": "#A8B7B8",
        },
        "fx": {"motion": 0.22, "glitch": 0, "chroma": 0, "decor": 0.12,
               "density": 0.18, "texture": 0.18, "flash": False, "onTwos": False,
               "koma": 0, "hud": "off", "bgSwitch": 0.1, "hideNo": True, "hideTime": True},
        "palette": {
            "banner_fill": "rgba(5,15,31,0.94)", "banner_stroke": "rgba(255,255,255,0.22)",
            "banner_accent": "#FFD36A", "banner_ink": "#FFF9E8", "banner_ink_stroke": "rgba(5,15,31,0.95)",
            "caption_metric": "#D9A875", "caption_shadow": "rgba(0,0,0,0.65)",
        },
    },
}

SHORT_SAFE_ZONE = {"left": 64, "right": 910, "top": 220, "bottom": 1480}
SHORT_BANNER_BOUNDS = {"x": 80, "y": 232, "width": 812, "height": 116}
SHORT_CAPTION_BOUNDS = {"x": 80, "y": 800, "width": 812, "height": 220}


def install_short_template(page, topic: str, domain: str, palette: dict) -> None:
    """Register JIZURA-native lyric captions and channel-specific visual accents."""
    page.evaluate(
        """({topic,domain,P}) => {
            const safe = {left:64,right:910,top:220,bottom:1480};
            const banner = {x:80,y:232,w:812,h:116};
            const captionCenter = (safe.left + safe.right) / 2;
            const fontOf = st => st.fonts.display?.[0] || st.fonts.body?.[0] || st.fonts.serif?.[0];
            J.LAYOUTS.shortCaption = {
                name: 'Native Short Caption',
                fits: n => n >= 1 && n <= 42,
                plan: (rng, cut, st) => ({font:fontOf(st)}),
                render(env) {
                    const {W,H,sc}=env, text=String(env.cut.text||'').replace(/\\s+/g,' ').trim();
                    const chars=[...text];
                    if (!chars.length || chars.length > 42) throw new Error('Short caption must contain 1..42 complete characters');
                    const lines=[];
                    const lineCount=Math.max(1,Math.ceil(chars.length/14));
                    const charsPerLine=Math.ceil(chars.length/lineCount);
                    for(let i=0;i<chars.length;i+=charsPerLine) lines.push(chars.slice(i,i+charsPerLine).join(''));
                    const maxLine=Math.max(...lines.map(line=>[...line].length));
                    const size=Math.min(68,760/Math.max(1,maxLine));
                    const metric=/(?:\\d|％|%|VIX|S&P|\\b\\d)/i.test(text);
                    const y=H*0.49;
                    let bb=null;
                    lines.forEach((line,index)=>{
                        const lineBox=J.mainDraw(env,{text:line,font:env.cut.params.font,size,
                            x:captionCenter,y:y+(index-(lines.length-1)/2)*size*1.12,
                            align:'center',track:0.02,color:metric?P.caption_metric:sc.fg,enter:'cut',
                            stroke:Math.max(1.5,size*0.045),strokeColor:sc.bg,
                            shadow:{color:P.caption_shadow,blur:size*0.12,dx:0,dy:size*0.035}});
                        if(!bb) bb=lineBox;
                        else if(lineBox) bb={x0:Math.min(bb.x0,lineBox.x0),y0:Math.min(bb.y0,lineBox.y0),
                            x1:Math.max(bb.x1,lineBox.x1),y1:Math.max(bb.y1,lineBox.y1)};
                    });
                    if(bb&&(bb.x0<safe.left||bb.x1>safe.right||bb.y0<safe.top||bb.y1>safe.bottom))
                        throw new Error(`Short caption exceeds mobile safe zone: ${JSON.stringify(bb)}`);
                    const u=J.E.outExpo(J.clamp(env.lt/0.22))*(1-J.E.inCubic(env.pOut));
                    if (u>0) {
                        env.line([[captionCenter-210,H*0.56],[captionCenter-210+420*u,H*0.56]],sc.accent,4,0.9,false);
                    }
                    return bb;
                }
            };
            const originalFrame=J.Renderer.prototype.frame;
            if (!J.Renderer.prototype.__yt3NativeShortBanner) {
                J.Renderer.prototype.frame=function(ctx,plan,t,opt={}) {
                    originalFrame.call(this,ctx,plan,t,opt);
                    if (plan.H <= plan.W || opt.transparent) return;
                    const scale=opt.scale||1;
                    ctx.save(); ctx.setTransform(scale,0,0,scale,0,0); ctx.globalAlpha=1;
            const accent=domain==='humanity_observatory'?'#F2A65A':domain==='yawa_archive'?'#D9A875':'#71C5E8';
                    ctx.globalAlpha=0.34;
                    if(domain==='byosan_money') {
                        ctx.strokeStyle=P.deco_wave; ctx.lineWidth=2;
                        ctx.beginPath(); ctx.moveTo(95,725);
                        for(let i=0;i<12;i++) {
                            const x=110+i*72, wave=Math.sin(t*1.2+i*0.78)*11;
                            const y=680-Math.max(0,Math.sin(i*0.43+0.3))*160+wave;
                            if(i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
                        }
                        ctx.stroke();
                        for(let i=0;i<7;i++) {
                            const x=145+i*112, h=58+((i*37)%100);
                            ctx.fillStyle=i%3===1?P.deco_bar:P.deco_bar_low;
                            ctx.fillRect(x,735-h,34,h);
                            ctx.fillRect(x-4,735-h-3+Math.sin(t*1.1+i)*4,42,4);
                        }
                        ctx.strokeStyle=P.deco_rule; ctx.lineWidth=1;
                        ctx.beginPath(); ctx.moveTo(90,1128); ctx.lineTo(898,1128); ctx.stroke();
                        for(let i=0;i<8;i++) {
                            const x=115+i*108, h=48+((i*29)%90);
                            ctx.fillStyle=P.deco_base; ctx.fillRect(x,1280-h,46,h);
                            ctx.fillStyle=P.deco_bar_low; ctx.fillRect(x,1278-h+Math.sin(t*1.7+i)*5,46,4);
                        }
                    } else {
                        ctx.strokeStyle=accent; ctx.lineWidth=2;
                        for(let i=0;i<5;i++) {
                            const y=520+i*135+Math.sin(t*0.8+i)*12;
                            ctx.globalAlpha=0.12+(i%2)*0.04;
                            ctx.beginPath(); ctx.ellipse(487,y,255+i*28,35+i*10,Math.sin(t*0.25+i)*0.08,0,Math.PI*2); ctx.stroke();
                        }
                        for(let i=0;i<22;i++) {
                            const x=86+((i*167+Math.sin(t*0.35+i)*16)%810);
                            const y=420+((i*97+Math.sin(t*0.45+i)*20)%1000);
                            ctx.globalAlpha=0.13+0.08*Math.sin(t*1.1+i);
                            ctx.fillStyle=accent; ctx.beginPath(); ctx.arc(x,y,2+(i%3),0,Math.PI*2); ctx.fill();
                        }
                    }
                    if(domain==='humanity_observatory') { ctx.restore(); return; }
                    ctx.globalAlpha=1;
                    const x=banner.x,y=banner.y,w=banner.w,h=banner.h;
                    const shimmer=0.035*Math.sin(t*1.8);
                    ctx.fillStyle=P.banner_fill; ctx.beginPath(); ctx.roundRect(x,y,w,h,20); ctx.fill();
                    ctx.strokeStyle=P.banner_stroke; ctx.lineWidth=2; ctx.stroke();
                    const bannerAccent=P.banner_accent;
                    ctx.fillStyle=bannerAccent; ctx.fillRect(x,y,10,h);
                    ctx.globalAlpha=0.32+shimmer; ctx.fillStyle=bannerAccent; ctx.fillRect(x+18,y+18,5,h-36); ctx.globalAlpha=1;
                    const topicLines=String(topic).split('\\n');
                    if(topicLines.length>2) throw new Error('Short banner topic must fit within two lines');
                    ctx.font='700 43px sans-serif';
                    const widest=Math.max(1,...topicLines.map(line=>ctx.measureText(line).width));
                    const topicSize=Math.min(43,790*43/widest);
                    ctx.font=`700 ${topicSize}px sans-serif`; ctx.textAlign='center'; ctx.textBaseline='middle';
                    ctx.lineJoin='round'; ctx.lineWidth=5; ctx.strokeStyle=P.banner_ink_stroke;
                    topicLines.forEach((line,index)=>{
                        const lineY=y+h/2+(index-(topicLines.length-1)/2)*topicSize*1.04;
                        ctx.strokeText(line,captionCenter,lineY);
                        ctx.fillStyle=P.banner_ink; ctx.fillText(line,captionCenter,lineY);
                    });
                    ctx.restore();
                };
                J.Renderer.prototype.__yt3NativeShortBanner=true;
            }
        }""",
        {"topic": topic, "domain": domain, "P": palette},
    )


def sha256(file: Path) -> str:
    digest = hashlib.sha256()
    with file.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def import_project(page, project: dict) -> None:
    with tempfile.TemporaryDirectory(prefix="yt3-short-jizura-") as directory:
        file = Path(directory) / "project.json"
        file.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
        page.set_input_files("#fileProject", str(file))


def render(source_video: Path, lrc: Path, output: Path, domain: str,
           topic: str, artist: str, seed: int,
           start_seconds: float = 0, duration_seconds: float = 60,
           native_scene: bool = False) -> None:
    if domain not in THEMES:
        raise ValueError(f"unsupported Shorts domain: {domain}")
    if not JIZURA_HTML.is_file() or not JIZURA_VERSION.is_file():
        raise FileNotFoundError("Pinned local JIZURA HTML or VERSION is missing")
    if not CHROME.is_file():
        raise FileNotFoundError("Google Chrome is required for JIZURA rendering")
    theme = THEMES[domain]
    output.parent.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="yt3-short-audio-") as directory:
        audio = Path(directory) / "short.wav"
        subprocess.run([
            "ffmpeg", "-y", "-loglevel", "error", "-ss", str(start_seconds),
            "-i", str(source_video), "-map", "0:a:0", "-t", str(duration_seconds), "-ar", "48000", "-ac", "2",
            "-c:a", "pcm_s16le", str(audio),
        ], check=True)
        project = {
            "version": 1, "timingOrder": 2, "themeId": "lyricpv",
            "title": topic, "artist": artist or theme["title"], "lyrics": "",
            "style": theme["style"], "mood": "editorial" if domain != "yawa_archive" else "calm",
            "extra": False, "wa": False, "horror": False, "kinetic": True,
            "typo": True, "lang": "ja", "keyBg": "off",
            "unify": domain != "humanity_observatory",
            "typeset": True, "seed": seed, "aspect": "9:16", "res": 1080,
            "fps": 30, "includeAudio": False,
            "colors": {"enabled": True, "accentOn": True, "accent": theme["scheme"]["accent"],
                       "ghostA": theme["scheme"]["ghostA"], "ghostB": theme["scheme"]["ghostB"]},
            "fx": theme["fx"], "timing": {"bpm": 0, "offset": 0, "snap": False,
                                             "tail": 0.4, "lineScale": 1.2},
            "overrides": {},
        }
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                executable_path=str(CHROME), headless=True, args=["--no-sandbox"]
            )
            try:
                page = browser.new_page(accept_downloads=True)
                page.goto(JIZURA_HTML.as_uri(), wait_until="load")
                page.evaluate(
                    """({style, scheme, variants}) => {
                        const pack = J.STYLES?.[style];
                        if (!pack?.schemes?.length) throw new Error('JIZURA style pack missing');
                        pack.schemes = pack.schemes.map((base,index) => ({...base, ...scheme,
                            ...(variants?.length ? variants[index % variants.length] : {})}));
                    }""",
                    {"style": theme["style"], "scheme": theme["scheme"],
                     "variants": theme.get("scheme_variants", [])},
                )
                install_short_template(page, topic, domain, theme["palette"])
                import_project(page, project)
                page.set_input_files("#audioFile", str(audio))
                page.wait_for_function(
                    "document.querySelector('#timeDur')?.textContent.trim() !== '00:00.00' "
                    "&& !document.querySelector('#audioName')?.textContent.includes('解析中')",
                    timeout=300_000,
                )
                page.set_input_files("#fileLrc", str(lrc))
                page.wait_for_function("document.querySelectorAll('#lineList li').length > 0", timeout=30_000)
                skip = page.locator(".tour-skip")
                if skip.is_visible():
                    skip.click()
                page.click("#modeEasy")
                saved = page.evaluate("JSON.parse(localStorage.getItem('jizura.project.v1'))")
                lrc_lyrics = saved.get("lyrics", "")
                saved.update({key: value for key, value in project.items() if key != "lyrics"})
                saved["lyrics"] = lrc_lyrics
                saved["colors"] = project["colors"]
                saved["fx"] = project["fx"]
                saved["title"] = ""
                saved["artist"] = ""
                saved["overrides"] = page.evaluate(
                    """({p, native}) => {
                        const st=J.resolveStyle(p), parsed=J.parseLyrics(p.lyrics), count=parsed.lines.length;
                        if (!count) throw new Error('Native Short has no timed caption lines');
                        const overrides={};
                        const baseOverride=native?{single:true,layout:'shortCaption',enter:'cut',exit:'cut'}:
                            {single:true,layout:'shortCaption',enter:'cut',exit:'cut',hold:'still',decor:[],bg:'none',cam:'push'};
                        for(let i=0;i<count;i++) if(!parsed.lines[i].interlude) overrides[String(i)]={...baseOverride};
                        const base=J.plan({...p,overrides},{duration:60});
                        for(let i=0;i<count;i++) {
                            if(parsed.lines[i].interlude) continue;
                            const cut=base.cuts.find(c=>c.line===i&&c.layout==='shortCaption');
                            if(!cut) throw new Error(`Native Short caption ${i} has no JIZURA cut`);
                            if([...cut.text].length>42) throw new Error(`Caption exceeds 42 characters: ${cut.text}`);
                            if(/[■█]$|(?:\.\.\.|…|⋯)$/u.test(cut.text)) throw new Error(`Incomplete or cursor caption: ${cut.text}`);
                            if(cut.enter!=='cut') throw new Error(`Short caption must enter as a complete phrase: ${cut.text}`);
                            const params={...cut.params,font:st.fonts.display?.[0]||st.fonts.body?.[0]||st.fonts.serif?.[0]};
                            const keep=native?{decor:cut.decor||[],treat:cut.treat||'none',treatP:cut.treatP||{},bg:cut.bg||'none',
                                bgP:cut.bgP||{},cam:cut.cam||'push',camP:cut.camP||{},hold:cut.hold||'still'}:
                                {decor:[],treat:'none',treatP:{},bg:'none',bgP:{},cam:'push',camP:{},hold:'still'};
                            const locked={utext:cut.utext||cut.text,layout:'shortCaption',enter:'cut',exit:'cut',
                                inDur:cut.inDur,outDur:cut.outDur,params,...keep,scheme:cut.scheme,seed:cut.seed,events:[]};
                            overrides[String(i)]={lock:true,lockedSeed:overrides[String(i)].lockedSeed,lockedCuts:[locked],single:true,
                                layout:'shortCaption',...(native?{}:{decor:[],bg:'none',cam:'push'})};
                        }
                        return overrides;
                    }""",
                    {"p": saved, "native": native_scene},
                )
                import_project(page, saved)
                page.wait_for_function(
                    "p => JSON.parse(localStorage.getItem('jizura.project.v1')||'null')?.aspect === p.aspect",
                    arg={"aspect": "9:16"}, timeout=30_000,
                )
                page.evaluate("""() => {
                    const audio = document.querySelector('#outAudio');
                    if (audio && audio.checked) audio.click();
                    document.querySelector('#outAspect').value = '9:16';
                    document.querySelector('#outRes').value = '1080';
                    document.querySelector('#outFps').value = '30';
                }""")
                with page.expect_download(timeout=1_800_000) as download:
                    page.click("#eMP4")
                download.value.save_as(str(output))
                saved = page.evaluate("JSON.parse(localStorage.getItem('jizura.project.v1'))")
                plan_audit = page.evaluate(
                    """({domain}) => {
                        const project=JSON.parse(localStorage.getItem('jizura.project.v1')||'null');
                        const st=J.resolveStyle(project);
                        const plan=J.plan(project,{duration:60});
                        const cuts=plan.cuts.filter(c=>c.line>=0&&c.layout==='shortCaption');
                        if(!cuts.length) throw new Error('Short JIZURA plan has no caption cuts');
                        if(cuts.some(c=>c.enter!=='cut')) throw new Error('Short JIZURA plan requires whole-phrase cut entrances');
                        if(cuts.some(c=>[...c.text].length>42||/[■█]$|(?:\\.\\.\\.|…|⋯)$/u.test(c.text)||c.enter==='type'||c.start<0||c.end<=c.start)) throw new Error('Short JIZURA plan failed complete-phrase caption checks');
                        const backgrounds=cuts.map(c=>String(st.schemes[c.scheme % st.schemes.length]?.bg||'').toLowerCase());
                        const backgroundSchemeChanges=backgrounds.slice(1).filter((bg,index)=>bg!==backgrounds[index]).length;
                        const allowedHumanityBackgrounds=['#292323','#332727','#382a28','#2e2524'];
                        if(domain==='humanity_observatory'&&(backgrounds.some(bg=>!allowedHumanityBackgrounds.includes(bg))||backgroundSchemeChanges<Math.ceil((backgrounds.length-1)*0.8)))
                            throw new Error(`Humanity Short requires warm charcoal background transitions without navy: ${JSON.stringify({backgrounds,backgroundSchemeChanges,schemes:st.schemes.map(s=>s.bg),fx:project.fx})}`);
                        if(plan.hud) throw new Error('Short JIZURA plan draws the HUD, whose empty-title fallback is UNTITLED');
                        if(project.style==='paper'&&domain==='byosan_money'&&cuts.some(c=>String(st.schemes[c.scheme % st.schemes.length]?.bg||'').toLowerCase()!=='#f7f5ef'))
                            throw new Error('Byosan Short must keep the KAFKA SIGNAL light canvas #F7F5EF');
                        return {caption_count:cuts.length,min_phrase_seconds:Math.min(...cuts.map(c=>c.dur)),
                            max_phrase_seconds:Math.max(...cuts.map(c=>c.dur)),hud_drawn:Boolean(plan.hud),topic_safe_zone:{left:64,right:910,top:220,bottom:1480},
                            background_scheme_changes:backgroundSchemeChanges,
                            text_bounds:{x:80,y:800,width:812,height:220},
                            banner_bounds:domain==='humanity_observatory'?null:{x:80,y:232,width:812,height:116}};
                    }""",
                    {"domain": domain},
                )
            finally:
                browser.close()
    project_file = output.with_suffix(".jizura.project.json")
    project_file.write_text(json.dumps(saved, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    duration_seconds = min(60, float(subprocess.run([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(output),
    ], check=True, capture_output=True, text=True).stdout.strip()))
    record = {
        "tool": "jizura", "jizura_version": JIZURA_VERSION.read_text().strip(),
        "jizura_sha256": sha256(JIZURA_HTML), "renderer_sha256": sha256(Path(__file__)),
        "project_sha256": sha256(project_file), "video_sha256": sha256(output),
        "domain": domain, "aspect": saved.get("aspect"), "width": 1080, "height": 1920,
        "duration_seconds": duration_seconds, "seed": saved.get("seed"),
        "visual_template": "native_vertical_kinetic_short", "elapsed_seconds": round(time.monotonic() - started, 2),
        "template_verification": plan_audit,
        "safe_zone": SHORT_SAFE_ZONE,
        "banner_bounds": SHORT_BANNER_BOUNDS,
        "caption_bounds": SHORT_CAPTION_BOUNDS,
    }
    record_file = output.with_suffix(".jizura.json")
    record_file.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    if len(sys.argv) not in (10, 11) or (len(sys.argv) == 11 and sys.argv[10] != "native"):
        raise SystemExit("usage: shorts_jizura.py SOURCE.mp4 CAPTIONS.lrc OUTPUT.mp4 DOMAIN TOPIC ARTIST SEED START_SECONDS DURATION_SECONDS [native]")
    try:
        render(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4],
               sys.argv[5], sys.argv[6], int(sys.argv[7]), float(sys.argv[8]), float(sys.argv[9]),
               len(sys.argv) == 11)
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        raise SystemExit(f"SHORTS_JIZURA_RENDER_FAILED: {error}") from error
