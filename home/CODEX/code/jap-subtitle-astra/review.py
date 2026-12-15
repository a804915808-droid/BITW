"""Local evidence preparation and draft validation. No network or publishing."""
import argparse, hashlib, json, math, re, subprocess
from pathlib import Path

FF = 'ffmpeg'
PROBE = 'ffprobe'

def require(ok, message):
    if not ok:
        raise ValueError(message)

def save(path, obj):
    with path.open('x', encoding='utf-8') as f:
        f.write(obj if isinstance(obj, str) else json.dumps(obj, ensure_ascii=False, indent=2))

def load(path):
    return json.loads(path.read_text('utf-8-sig'))

def identity(p):
    st = p.stat()
    return [str(p.resolve()), st.st_size, st.st_mtime_ns, st.st_ino]

def stamp(t):
    m, ms = divmod(round(t*1000),1000)
    m, s = divmod(m,60)
    h, m = divmod(m,60)
    return f'{h:02}:{m:02}:{s:02},{ms:03}'

def seconds(t):
    h,m,s,ms = map(int,re.split('[:,]',t))
    require(m<60 and s<60,'时间码异常')
    return h*3600+m*60+s+ms/1000

def interval(a,b,d):
    require(0<=a<b<=d and round(a*1000)<round(b*1000),f'时间越界或过短 {a}–{b}')

def read_srt(path,d):
    cues=[]
    for i,block in enumerate(re.split(r'\n[ \t]*\n+',path.read_text('utf-8-sig').strip()),1):
        if not block: continue
        lines=block.splitlines()
        require(len(lines)>=3 and lines[0].isdigit() and re.fullmatch(r'\d{2,}:\d\d:\d\d,\d{3} --> \d{2,}:\d\d:\d\d,\d{3}',lines[1]),f'检查 SRT 第 {i} 条')
        a,b=map(seconds,lines[1].split(' --> '))
        interval(a,b,d)
        cues.append(dict(id=f'J{i:06}',start=a,end=b,ja='\n'.join(lines[2:])))
    return sorted(cues,key=lambda x:x['start'])

def prepare(media,srt,out,track):
    info=json.loads(subprocess.check_output([PROBE,'-v','error','-show_streams','-show_format','-of','json',str(media)]))
    d=float(info['format']['duration'])
    require(math.isfinite(d) and d>0,'时长不可用')
    audio=[s for s in info['streams'] if s['codec_type']=='audio']
    require(0<=track<len(audio),'请检查音轨序号')
    video=any(s['codec_type']=='video' and not s.get('disposition',{}).get('attached_pic') for s in info['streams'])
    cues=read_srt(srt,d)
    tasks=[]
    def add(kind,a,b,ref=''):
        while a<b-0.001:
            end=min(a+20,b)
            tasks.append(dict(id=f'R{len(tasks)+1:06}',kind=kind,start=round(a,3),end=round(end,3),source=ref))
            a=end
    cursor=0
    for c in cues:
        a,b=c['start'],c['end']
        if a-cursor>=0.65: add('字幕空档，待判是否有声',cursor,a)
        if a<cursor or b-a<1 or b-a>7 or re.search(r'ない|ません|ううん|違う|[0-9０-９一二三四五六七八九十]',c['ja']):
            add('重叠、时长或语义风险',a,b,c['id'])
        cursor=max(cursor,b)
    if d-cursor>=0.65:add('片尾空档',cursor,d)
    for x in sorted(set(round(max(0,min(d-8,d*f-4)),3) for f in (0,.25,.5,.75,1))):
        add('分布抽查',x,min(d,x+8))
    if video:
        for i in range(0,math.ceil(d),20):add('画面巡查',i,min(i+20,d))
    data=dict(version=1,media=identity(media),duration=d,track=track,video=video,
              srt=identity(srt),sha256=hashlib.sha256(srt.read_bytes()).hexdigest(),cues=cues,tasks=tasks)
    out.mkdir(parents=True,exist_ok=False)
    save(out/'plan.json',data)
    save(out/'review.json',dict(plan_sha256=hashlib.sha256((out/'plan.json').read_bytes()).hexdigest(),
         checks={},rows=[dict(**c,zh='',status='pending',kind='dialogue',note='') for c in cues]))
    print(len(cues),'条来源',len(tasks),'项检查',out)

def extract(plan,out,start,end,fps):
    d=plan['duration']
    interval(start,end,d)
    require(end-start<=30.001 and 0.1<=fps<=10,'每段最多 30 秒，帧率 0.1–10')
    out.mkdir(parents=True,exist_ok=False)
    cmd=[FF,'-nostdin','-n','-v','error','-ss',str(start),'-i',plan['media'][0],'-t',str(end-start)]
    subprocess.run(cmd+['-map',f"0:a:{plan['track']}",'-ac','1','-ar','24000',str(out/'listen.wav')],check=True)
    frames=[]
    if plan['video']:
        subprocess.run(cmd+['-map','0:V:0','-vf',f'fps={fps}:round=up,scale=min(1280\\,iw):-2','-q:v','2',str(out/'%04d.jpg')],check=True)
        frames=[dict(file=p.name,approx=round(start+i/fps,3)) for i,p in enumerate(sorted(out.glob('*.jpg')))]
        require(frames,'没有成功取帧')
    save(out/'index.json',dict(start=start,end=end,track=plan['track'],frames=frames))
    print(out)

def render(plan,root,out):
    rev=load(root/'review.json')
    require(rev['plan_sha256']==hashlib.sha256((root/'plan.json').read_bytes()).hexdigest(),'复核版本不匹配')
    orig={c['id']:c for c in plan['cues']}
    tasks={t['id']:t for t in plan['tasks']}
    require(set(rev['checks'])==set(tasks),'检查项有遗漏或多余')
    issues=[]
    for k,v in rev['checks'].items():
        require(v['result'] in ('checked','uncertain','unavailable') and v['evidence'].strip(),k)
        if v['result']!='checked': issues.append([tasks[k],v])
    seen=set()
    ready=[]
    for r in rev['rows']:
        k=r['id']
        require(k not in seen and (k in orig or re.fullmatch(r'[VA]\d+',k)),k)
        seen.add(k)
        interval(r['start'],r['end'],plan['duration'])
        require(r['kind'] in ('screen','dialogue'),k)
        if k not in orig or any(r[f]!=orig[k][f] for f in ('ja','start','end')) or r['kind']=='screen':
            require(r['note'].strip(),'新增或修订需要依据 '+k)
        if r['status'] in ('uncertain','omit'):
            require(not r['zh'].strip() and r['note'].strip(),k)
            issues.append(r)
            continue
        z=r['zh'].strip()
        require(r['status']=='ok' and r['ja'].strip() and z and not re.search(r'听不清|无法辨认|待核实|看不清|^[…\.。]+$|\n\s*\n|\r|-->',z),k+' 尚未验收')
        ready.append(r)
    require(set(orig)<=seen and ready,'原编号缺失或无可用字幕')
    ready.sort(key=lambda r:(r['start'],r['kind']!='screen'))
    overlaps=[]
    active=[]
    for r in ready:
        active=[x for x in active if x['end']>r['start']]
        for x in active:
            require((x['start'],x['end'],x['zh'])!=(r['start'],r['end'],r['zh']),'重复行 '+r['id'])
            if x['kind']==r['kind']:
                require('重叠已核' in r['note'],'同类重叠需核实 '+r['id'])
            overlaps.append([x['id'],r['id']])
        active.append(r)
    text='\n\n'.join(f"{i}\n{stamp(r['start'])} --> {stamp(r['end'])}\n{r['zh'].strip()}" for i,r in enumerate(ready,1))+'\n'
    out.mkdir(parents=True,exist_ok=False)
    save(out/'audit.json',dict(issues=issues,overlaps=overlaps,checks=rev['checks'],count=len(ready)))
    save(out/'candidate.zh.srt',text)
    print('候选稿',len(ready),'记录项',len(issues),'并行显示',len(overlaps))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    sub=p.add_subparsers(dest='action',required=True)
    for name in ('prepare','extract','render'):
        q=sub.add_parser(name)
        if name=='prepare':
            q.add_argument('media',type=Path);q.add_argument('srt',type=Path)
            q.add_argument('--track',type=int,required=True)
        else:q.add_argument('root',type=Path)
        q.add_argument('out',type=Path)
        if name=='extract':
            q.add_argument('start',type=float);q.add_argument('end',type=float);q.add_argument('--fps',type=float,default=1)
    args=vars(p.parse_args())
    action=args.pop('action')
    if action=='prepare':prepare(**args)
    else:
        root=args.pop('root')
        plan=load(root/'plan.json')
        for label in ('media','srt'):
            require(identity(Path(plan[label][0]))==plan[label],'来源已变化，需新建计划')
        require(hashlib.sha256(Path(plan['srt'][0]).read_bytes()).hexdigest()==plan['sha256'],'字幕来源内容变化')
        if action=='extract':extract(plan,**args)
        else:render(plan,root,**args)
