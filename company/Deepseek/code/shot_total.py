import time
exec(open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\probe3.py").read().split("if __name__")[0])

url = "https://awesome-held-treo-suffering.trycloudflare.com/index.html%23total?x=" + str(int(time.time()))
st, b = get("image.thum.io", "/get/width/1200/noanimate/" + url)
print(st, len(b))
open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\fcpro27-stats\preview_total2.png", "wb").write(b)
