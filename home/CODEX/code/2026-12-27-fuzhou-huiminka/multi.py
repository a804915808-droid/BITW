import cv2 as c,numpy as np,sys,concurrent.futures
c.setNumThreads(1)
def go(it):
 n,path=it
 v=c.VideoCapture(path.strip());frames=[];last=None;i=y=0;low=[];idx=[]
 while True:
  if not v.grab():break
  i+=1
  if i%3!=1:continue
  a=v.retrieve()[1];h,w=a.shape[:2];a=a[int(h*.123):int(h*.881),:int(w*.978)]
  b=c.cvtColor(a,c.COLOR_BGR2GRAY)[:,::3].copy()
  if last is None:frames.append(a);last=b;continue
  H=len(b)
  def match(k,l):
   t=last[k-l:k];r=c.matchTemplate(b[:k+1],t,c.TM_CCOEFF_NORMED).ravel();d=k-l-r.argmax()
   return (r.max() if t.std()>7 else 0,d)
  score,d=match(H-8,round(H*.45))
  if score<.86:score,d=max((score,d),match(H-14,H//5),match(H*3//4,H//3))
  if score<.63:low.append(i);continue
  if d>0:
   frames.append(a[-d:]);last=b;y+=d;idx.append((y+H,i))
 img=np.vstack(frames); W=352;L=round(1650*len(img[0])/W)
 for j in range(0,len(img),L):
  a=img[j:j+L+65];c.imwrite('work/m%d_%d.png'%(n,j//L),c.resize(a,(W,round(len(a)*W/len(a[0]))),interpolation=c.INTER_AREA))
 np.savetxt('work/idx%d'%n,idx,fmt='%d')
 print(n,len(img),L,(len(img)-1)//L,len(low),low[:6],low[-4:],flush=True)
with concurrent.futures.ThreadPoolExecutor(3) as ex:list(ex.map(go,enumerate(open('work/list.txt'))))
