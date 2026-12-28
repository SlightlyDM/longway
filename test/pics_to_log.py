import base64,glob,io,sys
from PIL import Image
for f in sorted(glob.glob('/tmp/shots/*.png')):
    im=Image.open(f).convert('RGB'); im=im.resize((im.width*3//4,im.height*3//4)) if im.width>700 else im; o=io.BytesIO(); im.save(o,'JPEG',quality=70); t=base64.b64encode(o.getvalue()).decode(); n=f.split('/')[-1][:-4]
    for i in range(0,len(t),4000): print(f'PIC {n} {i//4000:03d} {t[i:i+4000]}')
