import html
E=html.escape
W,H=1400,970
o=[]
def box(x,y,w,h,cls,t,s=None,s2=None,id=None,mode=None):
    a=f' id="{id}"' if id else ''
    o.append(f'<g class="{cls}"{a}><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6"/>')
    lines=[l for l in (t,s,s2) if l]
    n=len(lines); cy=y+h/2; step=19
    start=cy-(n-1)*step/2
    for i,l in enumerate(lines):
        c='bt' if i==0 else 'bs'
        sid=''
        if id and i>0: sid=f' id="{id}-s{i}"'
        o.append(f'<text class="{c}"{sid} x="{x+w/2}" y="{start+i*step}" text-anchor="middle" dominant-baseline="central">{E(l)}</text>')
    o.append('</g>')
def line(x1,y1,x2,y2,cls='ln',both=True):
    ms=' marker-start="url(#ah)"' if both else ''
    o.append(f'<line class="{cls}" x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}"{ms} marker-end="url(#ah)"/>')
def label(x,y,t,cls='lb',anchor='start',id=None):
    a=f' id="{id}"' if id else ''
    o.append(f'<text class="{cls}"{a} x="{x}" y="{y}" text-anchor="{anchor}">{E(t)}</text>')
def cyl(x,y,w,h,t,s,s2=None,id=None):
    a=f' id="{id}"' if id else ''
    o.append(f'<g class="db"{a}><path d="M{x} {y+10} a{w/2} 10 0 0 0 {w} 0 v{h-20} a{w/2} 10 0 0 1 {-w} 0 Z"/><ellipse cx="{x+w/2}" cy="{y+10}" rx="{w/2}" ry="10"/>')
    ls=[l for l in (t,s,s2) if l]; base=y+h/2+8
    for i,l in enumerate(ls):
        sid=f' id="{id}-s{i}"' if (id and i>0) else ''
        o.append(f'<text class="{"bt" if i==0 else "bs"}"{sid} x="{x+w/2}" y="{base+(i-(len(ls)-1)/2)*19}" text-anchor="middle" dominant-baseline="central">{E(l)}</text>')
    o.append('</g>')

o.append(f'<svg viewBox="0 0 {W} {H}" role="img" aria-labelledby="dt dd"><title id="dt">GinaHotel yazılım mimarisi</title><desc id="dd">İstemciler API katmanına, API katmanı modüler monolit içindeki alan modüllerine bağlanır. Modüller olay yolu üzerinden haberleşir ve dış sistemlere entegrasyon katmanındaki adaptörlerle bağlanır ve dış sistemlere adaptörlerle bağlanır. Veri PostgreSQL üzerinde, Türkiye’de durur.</desc>')
o.append('<defs><marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1L9 5L1 9z" fill="var(--ink)"/></marker></defs>')

# clients
label(20,22,'İstemciler','zt')
cl=[('Sahip paneli','Web, mobil öncelikli'),('Resepsiyon','Housekeeping, mobil web'),('Misafir web','Rezervasyon, check-in'),('Misafir mesaj, telefon','WhatsApp, sohbet, sesli AI'),('Dış geliştirici','Açık API, webhook')]
for i,(t,s) in enumerate(cl):
    x=20+i*208; box(x,34,188,58,'cl',t,s); line(x+94,94,x+94,124)
# gateway
box(20,128,1020,56,'gw','API katmanı · Fastify /v1 · OpenAPI','Kimlik + 2FA · roller · otel bağlamı (RLS) · hız sınırı · İngilizce sözleşme')
# platform boundary
o.append('<rect class="bd" x="20" y="204" width="1020" height="590" rx="10"/>')
label(36,226,'GinaHotel platformu · modüler monolit (web + worker, tek imaj)','zt')
# module group
o.append('<rect class="grp" x="36" y="238" width="988" height="196" rx="8"/>')
label(50,258,'Alan modülleri · her modül kendi tablolarının sahibi, birbirini olaylarla tetikler','zs')
mods=[('pms','PMS çekirdeği','Oda, fiyat, rezervasyon defteri','Folyo, housekeeping, KBS'),('rm','Self rezervasyon','Teklif, 15 dk tutma','Fazla satış kilidi'),('ss','Self servis','Online check-in, kimlik','Kapı kodu, KBS'),('bt','Bütçe ve P&L','Bütçe, gerçekleşen','Ay ve yıl sonu kâr tahmini'),
      ('kpi','KPI ve raporlama','Doluluk, ADR, RevPAR','Günlük, haftalık, aylık'),('gy','Gelir yönetimi','Fiyat önerisi','Sahip onayıyla yayın'),('rv','Review manager','Yorum toplama, analiz','Yanıt taslağı'),('ai','AI ajan orkestratörü','Sahip, misafir, sesli ajan','Araç çağrıları, insana aktarma')]
for i,(id,t,s,s2) in enumerate(mods):
    r,c=divmod(i,4); x=50+c*244; y=270+r*82
    box(x,y,228,72,'md',t,s,s2,id=id)
# bus
for x in (164,408,652,896): line(x,436,x,466)
box(36,470,988,40,'bus','Entegrasyon katmanı (integration hub) ve olay yolu')
chips=['Olay yolu (outbox)','Gelen kutusu (webhook)','İş kuyruğu, yeniden deneme','Adaptörler, kayıt defteri','Şifreli bağlantı, sağlık']
o.append('<rect class="busb" x="36" y="510" width="988" height="54" rx="0"/>')
for i,t in enumerate(chips):
    x=46+i*196; box(x,518,186,38,'chip',t)
# data
for x in (150,390,630,870): line(x,566,x,612,'ln sql',both=True)
label(160,594,'SQL · modül tablo sahipliği','zs')
cyl(40,616,220,100,'Operasyonel veri','PMS defteri, folyo','Misafir (alan şifreli)',id='op')
cyl(280,616,220,100,'Analitik özet','Gece geliri, KPI','OTB anlık görüntü')
cyl(520,616,220,100,'Entegrasyon kayıtları','Gelen/giden kutusu, iş','Çağrı kaydı (veri yok)')
cyl(760,616,220,100,'Dosya deposu','Excel içe aktarma','PDF raporlar')
label(40,746,'PostgreSQL · Türkiye’de barındırma · her tabloda hotel_id + satır düzeyi güvenlik (RLS) · şifreli yedek','zs')
label(40,770,'Kart verisi platforma hiç girmez · biyometri saklanmaz · yurt dışı sağlayıcılar KVKK aktarım envanterinde','zs')
# externals
o.append('<rect class="bd ext" x="1080" y="128" width="300" height="812" rx="10"/>')
label(1096,150,'Dış sistemler (yalnızca adaptörlerle)','zt')
ex=[('cm','Kanal yöneticileri','Channex, SiteMinder → OTA’lar'),('dp','Dış PMS','Elektraweb, Opera, Sedna, Mews'),('od','Ödeme','iyzico · link, depozito, iade'),('ef','e-Fatura, e-Arşiv','Otelin özel entegratörü'),('pos','Restoran POS, yazar kasa','Odaya yolla · Faz 2'),('ya','Yasal bildirim','KBS (entegratör), TGA'),('ms','Mesajlaşma','WhatsApp, SMS, e-posta'),('kl','Kapı kilidi, anahtar kutusu','Seam · TTLock, Nuki, KeyNest'),('kd','Kimlik doğrulama, tarayıcı','Sumsub · resepsiyon tarayıcısı'),('ll','Yapay zekâ','Claude API'),('tel','Sesli asistan, telefon','Ses AI platformu · TR operatör SIP'),('yo','Yorum kaynakları','Booking, Google, TripAdvisor'),('kr','Kur','TCMB')]
for i,(id,t,s) in enumerate(ex):
    box(1096,162+i*58,268,50,'ex',t,s,id=id)
# bus -> externals
o.append('<path class="ln thick" d="M1026 490 L1078 490" marker-start="url(#ah)" marker-end="url(#ah)"/>')
# channel->extpms in mode B
o.append('<g id="dagitim" class="fade"><path class="ln dash" d="M1364 187 C1392 187 1392 245 1364 245" fill="none" marker-start="url(#ah)" marker-end="url(#ah)"/></g>')
# infra
box(20,810,1020,78,'inf','Altyapı · Türkiye’de barındırma','web + worker konteyneri (aynı imaj) · PostgreSQL + şifreli yedek · GitHub, CI (test → imaj)','Gözlem: yapılandırılmış log (kişisel veri maskeli), sağlık uç noktası, entegrasyon sağlık paneli')
o.append('</svg>')
open(__import__('os').path.join(__import__('os').path.dirname(__file__),'svg.html'),'w').write('\n'.join(o))
print('ok')
