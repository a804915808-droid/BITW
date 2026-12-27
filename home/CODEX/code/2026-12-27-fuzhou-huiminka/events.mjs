import fs from 'node:fs/promises'
import {Workbook,SpreadsheetFile} from '@oai/artifact-tool'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const w=Workbook.create()
const [done,pending,reports,leads]=JSON.parse(execFileSync('python',['-X','utf8','-c',`import csv,json,pathlib
p=pathlib.Path('../../data/2026-12-27-fuzhou-huiminka')
print(json.dumps([list(csv.reader(f.open(encoding="utf-8-sig")))[1:] for f in sorted(p.glob("[1-4]-*.csv"))]))`],{encoding:'utf8'}))
const tabs=[['已开展','2026年福州“清新福建”文旅惠民卡线下推广','群聊现场记录或工作汇报确认。同一项目的多个日期合并列示，日期范围不代表每天均已核验。',done],['待核实','已有方案、排班或布展记录','尚缺现场执行凭证。寄海东街口后续排班单列，未重复计入已开展项目。',pending],['公开报道','福州现场报道与媒体活动','前两项报道使用惠民卡简称，品牌全称待核。其余为媒体活动，均不计入已确认地推。',reports],['校企线索','进校园与进企业线索','月份取自文件目录。仅凭发卡文件无法确认到访、摆摊或现场推介。',leads]]
for(const [name,title,note,rows] of tabs){
 const s=w.worksheets.add(name),r=x=>s.getRange(x),last=rows.length+3
 s.showGridLines=false
 for(const i of [1,2]){r('A'+i+':E'+i).merge();r('A'+i).values=[[i===1?title:note]]}
 r('A3:E'+last).values=[['类别或状态','2026年时间','活动与点位','宣传内容与核实说明','依据或报道链接'],...rows]
 const all=r('A1:E'+last)
 all.format.font={name:'Microsoft YaHei',size:10,color:'#19344A'}
 all.format.wrapText=true;all.format.verticalAlignment='center'
 ;[110,165,238,388,336].forEach((v,i)=>r('ABCDE'[i]+'3').format.columnWidthPx=v)
 for(let i=4;i<=last;i++){const line=r('A'+i+':E'+i);line.format.fill=i%2?'#EDF5F6':'#F9FBFC';line.format.rowHeightPx=106;r('A'+i).format.font={bold:true,color:name==='待核实'?'#994A14':'#096960'}}
 for(const [i,fill,color,h] of [[1,'#16354E','#FFFFFF',44],[2,'#DDEDEE','#26455B',34],[3,'#116C69','#FFFFFF',32]]){
 const f=r('A'+i+':E'+i).format;f.fill=fill;f.font={bold:i!==2,size:i===1?15:10,color};f.rowHeightPx=h}
 s.freezePanes.freezeRows(3)
}
w.recalculate()
await fs.mkdir('outputs/20261227',{recursive:true})
await (await SpreadsheetFile.exportXlsx(w)).save('outputs/20261227/福州惠民卡线下宣传活动清单.xlsx')
