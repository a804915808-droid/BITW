import fs from 'node:fs/promises'
import {Workbook,SpreadsheetFile} from '@oai/artifact-tool'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const w=Workbook.create()
const [done,pending,reports,leads,gifts]=JSON.parse(execFileSync('python',['-X','utf8','-c',`import csv,json,pathlib
p=pathlib.Path('../../data/2026-12-27-fuzhou-huiminka')
print(json.dumps([list(csv.reader(f.open(encoding="utf-8-sig")))[1:] for f in sorted(p.glob("[1-5]-*.csv"))]))`],{encoding:'utf8'}))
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
const s=w.worksheets.add('礼品领用'),r=x=>s.getRange(x)
s.showGridLines=false
for(const i of [1,2])r('A'+i+':G'+i).merge()
r('A1').values=[['2026年福州惠民卡宣传礼品领用明细']]
r('A2').values=[['来源为用户提供的领用表截图。年份按活动清单推定，领用人空白沿用原图。领用量与现场赠送量分别记录。']]
const data=gifts.slice(0,-1).map(([date,a,b,,event,status,detail])=>{
 const [,month,day]=date.split('-').map(Number)
 return [month,day,Number(a),b?Number(b):null,event||null,status,detail]
})
if(data.length!==8) throw Error('请按新版明细行数调整汇总范围')
r('A3:G11').values=[['领用日期','小猫（只）','温变中猫（只）','合计（只）','领用人（原表）','用途标注','活动核对说明'],...data.map(([m,d,a,b,c,f,g])=>[Date.UTC(2026,m-1,d)/86400000+25569,a,b,null,c,f,g])]
r('A4:A11').setNumberFormat('m"月"d"日"')
for(let i=4;i<=11;i++)r('D'+i).formulas=[['=SUM(B'+i+':C'+i+')']]
r('A12').values=[['合计']]
r('B12:D12').formulas=[['=SUM(B4:B11)','=SUM(C4:C11)','=SUM(D4:D11)']]
r('A1:G12').format.font={name:'Microsoft YaHei',size:10,color:'#19344A'}
r('A1:G12').format.verticalAlignment='center'
r('A1:G12').format.wrapText=true
r('A3:F12').format.horizontalAlignment='center'
;[110,102,135,98,140,110,425].forEach((v,i)=>r('ABCDEFG'[i]+'3').format.columnWidthPx=v)
for(let i=4;i<=11;i++){
 const f=r('A'+i+':G'+i).format;f.fill=i%2?'#EDF5F6':'#F9FBFC';f.rowHeightPx=54
 r('F'+i).format.font={bold:true,color:data[i-4][4]?'#096960':'#994A14'}
}
for(const [i,fill,color,h] of [[1,'#16354E','#FFFFFF',44],[2,'#DDEDEE','#26455B',34],[3,'#116C69','#FFFFFF',34],[12,'#16354E','#FFFFFF',38]]){
 const f=r('A'+i+':G'+i).format;f.fill=fill;f.font={bold:i!==2,size:i===1?15:10,color};f.rowHeightPx=h}
s.freezePanes.freezeRows(3)
w.recalculate()
await fs.mkdir('outputs/20261227',{recursive:true})
await (await SpreadsheetFile.exportXlsx(w)).save('outputs/20261227/福州惠民卡线下宣传活动清单-含礼品领用.xlsx')
