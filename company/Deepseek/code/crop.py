import cv2
img = cv2.imread(r"output\bw1_color.png")
h, w = img.shape[:2]
print("output size", w, "x", h)
crop = img[int(h*0.30):int(h*0.62), int(w*0.02):int(w*0.46)]
cv2.imwrite(r"output\bw1_crop.png", crop)
print("crop", crop.shape)
