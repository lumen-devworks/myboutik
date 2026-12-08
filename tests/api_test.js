// Rejoue les parcours importants sur un vrai serveur PHP et une base d'essai vide.
// Ne jamais lancer contre le site reel : le script refuse toute autre adresse que localhost.
// Usage : API_URL=http://127.0.0.1:8080 ADMIN_PASSWORD=... node tests/api_test.js
const API = process.env.API_URL || 'http://127.0.0.1:8080';
const ADMIN = process.env.ADMIN_PASSWORD || '';
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(API)) { console.error('Refus : ces tests ecrivent en base, ils ne tournent que sur localhost.'); process.exit(2); }

let failed = 0, passed = 0;
const check = (label, condition, detail) => {
  if (condition) { passed++; console.log('  ok  ' + label); return; }
  failed++;
  const message = label + (detail !== undefined ? ' -> ' + JSON.stringify(detail).slice(0, 300) : '');
  // Sur GitHub, "::error::" rend le message lisible sans se connecter.
  console.error((process.env.GITHUB_ACTIONS ? '::error::' : '  ECHEC  ') + message);
};
const call = async (path, body, token) => {
  const r = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch (e) { json = { success: false, message: 'Reponse non JSON : ' + text.slice(0, 200) }; }
  return { status: r.status, ...json };
};
const admin = (action, extra) => call('/admin?action=' + action, Object.assign({ password: ADMIN }, extra));

const newSeller = async (label, whatsapp) => {
  const email = label + '@essai.test', password = 'motdepasse-essai';
  const reg = await call('/auth?action=register', { email, password, full_name: 'Vendeur ' + label });
  const token = new URL(reg.data.verify_link_dev_only).searchParams.get('verify');
  await call('/auth?action=verify', { token });
  const login = await call('/auth?action=login', { email, password });
  if (whatsapp) await call('/auth?action=profile_update', { whatsapp_number: whatsapp }, login.data.token);
  const shop = await call('/boutiques?action=create', { name: 'Boutique ' + label, city: 'Abidjan', country: "Côte d'Ivoire" }, login.data.token);
  const product = await call('/products?action=create', { boutique_id: shop.data.id, name: 'Produit ' + label, price: 5000, stock_qty: 50, status: 'active', is_physical: 1 }, login.data.token);
  return { email, password, jwt: login.data.token, userId: login.data.user.id, shop: shop.data, productId: product.data.id };
};
const order = async (s, phone, name) => {
  const r = await call('/shop?action=checkout', { slug: s.shop.slug, customer: { name, phone, address: 'Cocody' }, items: [{ product_id: s.productId, qty: 1 }] });
  const found = await call('/shop?action=orders_lookup', { slug: s.shop.slug, phone, name });
  const list = await call('/orders?action=list&boutique_id=' + s.shop.id, null, s.jwt);
  const ref = found.data && found.data[0] && found.data[0].ref;
  return { ok: r.success, ref, id: (list.data || []).find(o => o.ref === ref)?.id };
};
const setStatus = (s, id, status) => call('/orders?action=update_status', { boutique_id: s.shop.id, id, status }, s.jwt);
const review = (s, ref, phone, extra) => call('/shop?action=review_add', Object.assign({ slug: s.shop.slug, product_id: s.productId, ref, phone, rating: 5, comment: 'Essai' }, extra));
const reviews = async s => (await call('/shop?action=reviews&slug=' + s.shop.slug + '&product_id=' + s.productId)).data || [];

(async () => {
  console.log('Installation');
  const install = await call('/install');
  check('la base se cree', install.success, install);
  check('le serveur repond', (await call('/health')).success);

  console.log('Vendeur, boutique, commande');
  const seller = await newSeller('vendeur', '+225 05 05 05 05 05');
  check('compte, boutique et produit crees', seller.jwt && seller.shop.id && seller.productId);
  check('la boutique publique repond', (await call('/shop?action=boutique&slug=' + seller.shop.slug)).success);
  const customerPhone = '+225 07 11 22 33 44';
  const o1 = await order(seller, customerPhone, 'Awa Kone');
  check('un client commande et retrouve sa commande', o1.ok && o1.ref && o1.id, o1);
  check('un autre nom ne donne pas acces', !(await call('/shop?action=orders_lookup', { slug: seller.shop.slug, phone: customerPhone, name: 'Inconnu Total' })).success);

  console.log('Avis clients');
  check('pas d\'avis sans commande', !(await call('/shop?action=review_add', { slug: seller.shop.slug, product_id: seller.productId, rating: 5, customer_name: 'Faux' })).success);
  const notDelivered = await review(seller, o1.ref, customerPhone);
  check('pas d\'avis avant la livraison', !notDelivered.success, notDelivered);
  await setStatus(seller, o1.id, 'delivered');
  const track = await call('/shop?action=track_order', { slug: seller.shop.slug, ref: o1.ref, phone: customerPhone });
  check('le suivi autorise l\'avis', track.success && track.data.can_review === true, track);
  check('le suivi ne revele pas le numero', track.data && !('customer_phone' in track.data) && !('external_ref' in track.data));
  const firstReview = await review(seller, o1.ref, customerPhone);
  check('l\'acheteur peut donner son avis', firstReview.success, firstReview);
  const published = await reviews(seller);
  check('le nom publie est raccourci', published.length === 1 && published[0].customer_name === 'Awa K.', published);
  check('un deuxieme avis est refuse', (await review(seller, o1.ref, customerPhone)).status === 409);
  check('un mauvais telephone est refuse', !(await review(seller, o1.ref, '0700000000')).success);

  const own = await order(seller, '+225 05 05 05 05 05', 'Vendeur Lui Meme');
  await setStatus(seller, own.id, 'delivered');
  check('pas d\'avis avec le numero du vendeur', (await review(seller, own.ref, '+225 05 05 05 05 05')).status === 403);

  const manual = await call('/orders?action=create', { boutique_id: seller.shop.id, customer_name: 'Ami Fidele', customer_phone: '+225 01 99 88 77 66', items: [{ product_id: seller.productId, qty: 1 }] }, seller.jwt);
  check('commande manuelle creee', manual.success, manual);
  await setStatus(seller, manual.data.id, 'delivered');
  check('pas d\'avis sur une commande manuelle', (await review(seller, manual.data.ref, '+225 01 99 88 77 66')).status === 403);

  console.log('Photos');
  const zlib = require('zlib');
  const crc32 = buf => { let c, r = -1; for (const b of buf) { c = (r ^ b) & 255; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; r = (r >>> 8) ^ c; } return (r ^ -1) >>> 0; };
  const chunk = (type, data) => { const t = Buffer.concat([Buffer.from(type), data]); const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(t)); return Buffer.concat([l, t, c]); };
  const png = size => { // motif peu compressible, comme une vraie photo
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.alloc((size * 3 + 1) * size); for (let i = 0; i < raw.length; i++) raw[i] = i % (size * 3 + 1) ? (i * 7919 >> 3) & 255 : 0;
    return 'data:image/png;base64,' + Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
  };
  const imageReq = async u => { const r = await fetch(u); const b = Buffer.from(await r.arrayBuffer()); let longest = 0; for (let i = 2; i < b.length - 8 && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) if (b[i + 1] === 0xc0 || b[i + 1] === 0xc2) { longest = Math.max(b.readUInt16BE(i + 5), b.readUInt16BE(i + 7)); break; } return { status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), size: b.length, longest }; };
  const withPhoto = await call('/products?action=create', { boutique_id: seller.shop.id, name: 'Produit photo', price: 1000, stock_qty: 5, status: 'active', is_physical: 1, image_url: png(800) }, seller.jwt);
  check('produit avec photo cree', withPhoto.success, withPhoto);
  await call('/products?action=image_add', { boutique_id: seller.shop.id, product_id: withPhoto.data.id, data: png(600) }, seller.jwt);
  await call('/boutiques?action=update', { id: seller.shop.id, logo_url: png(100) }, seller.jwt);
  const ownShops = await call('/boutiques?action=list', null, seller.jwt);
  const ownShop = (ownShops.data || []).find(b => b.id === seller.shop.id) || {};
  check('la liste des boutiques du vendeur ne contient pas le logo', ownShops.success && !JSON.stringify(ownShops.data).includes('data:image') && ownShop.has_logo === true && ownShop.slug === seller.shop.slug && ownShop.my_role === 'owner' && ownShop.stats, ownShop);
  const fullShop = await call('/boutiques?action=get&id=' + seller.shop.id, null, seller.jwt);
  check('Parametres recoit le logo complet', fullShop.success && String(fullShop.data.logo_url).startsWith('data:image'), fullShop.message);
  const live = await call('/analytics?action=live&boutique_id=' + seller.shop.id, null, seller.jwt);
  const onb = (live.data || {}).onboarding || {};
  check('le guide de demarrage voit logo, produits et commandes', Number(onb.has_logo) === 1 && Number(onb.produits) >= 1 && Number(onb.commandes) >= 1, onb);
  const listText = await (await fetch(API + '/shop?action=products&slug=' + seller.shop.slug)).text();
  check('la liste ne contient plus aucune photo', !listText.includes('data:image') && listText.length < 20000, listText.length);
  const listed1 = JSON.parse(listText).data.find(p => p.id === withPhoto.data.id);
  check('la liste donne les adresses des photos', listed1.image_url.includes('/image?') && listed1.thumb_url.includes('product_thumb') && listed1.images.length >= 1 && listed1.images[0].data.includes('gallery'), listed1);
  const full = await imageReq(listed1.images[0].data);
  check('la photo complete s\'affiche', full.status === 200 && full.type.startsWith('image/') && full.size > 1000, full);
  check('le navigateur peut la garder 30 jours', /max-age=2592000/.test(full.cache), full);
  const thumb = await imageReq(listed1.thumb_url), thumbAgain = await imageReq(listed1.thumb_url);
  check('la miniature est une image reduite', thumb.status === 200 && thumb.type === 'image/jpeg' && thumb.longest === 400, thumb);
  check('la miniature reste identique', thumbAgain.size === thumb.size && thumbAgain.type === 'image/jpeg', thumbAgain);
  const detail = await call('/shop?action=product&slug=' + seller.shop.slug + '&id=' + withPhoto.data.id);
  check('la fiche produit ne contient pas de photo', detail.success && !JSON.stringify(detail.data).includes('data:image'), detail.message);
  const shopInfo = await call('/shop?action=boutique&slug=' + seller.shop.slug);
  check('le logo passe par une adresse', shopInfo.data.logo_url.includes('boutique_logo') && (await imageReq(shopInfo.data.logo_url)).status === 200, shopInfo.data.logo_url);
  const ownView = await call('/products?action=get&boutique_id=' + seller.shop.id + '&id=' + withPhoto.data.id, null, seller.jwt);
  check('le vendeur garde ses photos dans le tableau de bord', ownView.success && ownView.data.image_url.startsWith('data:image'), ownView.message);
  const ownList = (await call('/products?action=list&boutique_id=' + seller.shop.id, null, seller.jwt)).data || [];
  const ownPhoto = ownList.find(p => p.id === withPhoto.data.id) || {}, ownNoPhoto = ownList.find(p => p.id === seller.productId) || {};
  check('la liste Produits donne une petite photo', String(ownPhoto.thumb_url).includes('item_thumb') && ownNoPhoto.thumb_url === '' && !JSON.stringify(ownList).includes('data:image'), [ownPhoto.thumb_url, ownNoPhoto.thumb_url]);
  check('la petite photo de la liste s\'affiche', (await imageReq(ownPhoto.thumb_url)).type === 'image/jpeg');
  // Ajout rapide par photos : un appel par article, plusieurs photos, tailles avec stock reparti.
  const quick = await call('/products?action=create', { boutique_id: seller.shop.id, name: 'Ensemble rapide', price: 8500, compare_at_price: 10000, cost_price: 7000, stock_qty: 50, status: 'active', is_physical: true, track_inventory: true,
    image_url: png(500), extra_images: [png(450), png(420)], options_json: JSON.stringify([{ name: 'Taille', values: ['S', 'M', 'L', 'XL'] }]),
    variants: [{ name: 'S', stock_qty: 13 }, { name: 'M', stock_qty: 13 }, { name: 'L', stock_qty: 12 }, { name: 'XL', stock_qty: 12 }] }, seller.jwt);
  const quickFull = await call('/products?action=get&boutique_id=' + seller.shop.id + '&id=' + (quick.data && quick.data.id), null, seller.jwt);
  const qv = (quickFull.data && quickFull.data.variants) || [];
  check('ajout rapide : article cree avec ses tailles et son stock', quick.success && qv.length === 4 && qv.reduce((n, v) => n + Number(v.stock_qty), 0) === 50, qv);
  check('ajout rapide : toutes les photos de l\'article sont gardees', quickFull.success && (quickFull.data.images || []).length >= 2, (quickFull.data && quickFull.data.images || []).length);
  await call('/products?action=update', { boutique_id: seller.shop.id, id: withPhoto.data.id, image_url: png(700) }, seller.jwt);
  const changed = JSON.parse(await (await fetch(API + '/shop?action=products&slug=' + seller.shop.slug)).text()).data.find(p => p.id === withPhoto.data.id);
  check('une nouvelle photo change d\'adresse', changed.thumb_url !== listed1.thumb_url, changed.thumb_url);
  check('la nouvelle miniature s\'affiche', (await imageReq(changed.thumb_url)).type === 'image/jpeg');
  const dir = await (await fetch(API + '/directory?action=boutiques')).text();
  check('l\'annuaire ne contient pas de photo', !dir.includes('data:image'), dir.length);

  console.log('Photos des commandes');
  const dress = await call('/products?action=create', { boutique_id: seller.shop.id, name: 'Robe pagne', price: 18000, stock_qty: 10, status: 'active', is_physical: 1, image_url: png(800), variants: [{ name: 'Rouge / M', price: 18000, stock_qty: 5 }] }, seller.jwt);
  const dressFull = await call('/products?action=get&boutique_id=' + seller.shop.id + '&id=' + dress.data.id, null, seller.jwt);
  const red = (dressFull.data.variants || [])[0] || {};
  const bought = await call('/shop?action=checkout', { slug: seller.shop.slug, customer: { name: 'Mariam Toure', phone: '+225 07 31 32 33 34', address: 'Yopougon' }, items: [{ product_id: dress.data.id, variant_id: red.id, qty: 2 }] });
  check('commande d\'une variante', bought.success && red.name === 'Rouge / M', bought);
  const ordersList = (await call('/orders?action=list&boutique_id=' + seller.shop.id, null, seller.jwt)).data || [];
  const dressRow = ordersList.find(o => o.customer_name === 'Mariam Toure') || {};
  check('la liste des commandes donne la photo et le nombre d\'articles', String(dressRow.first_thumb_url).includes('item_thumb') && Number(dressRow.item_count) === 2 && !JSON.stringify(ordersList).includes('data:image'), dressRow);
  const dressOrder = await call('/orders?action=get&boutique_id=' + seller.shop.id + '&id=' + dressRow.id, null, seller.jwt);
  const dressItem = ((dressOrder.data || {}).items || [])[0] || {};
  check('la commande montre la variante choisie', dressItem.variant_name === 'Rouge / M' && dressItem.product_name === 'Robe pagne - Rouge / M', dressItem);
  const itemPhoto = await imageReq(dressItem.thumb_url);
  check('la photo de l\'article s\'affiche en petit', itemPhoto.status === 200 && itemPhoto.type === 'image/jpeg' && itemPhoto.longest === 400, itemPhoto);
  check('suppression du produit commande', (await call('/products?action=delete', { boutique_id: seller.shop.id, id: dress.data.id }, seller.jwt)).success);
  check('le produit supprime quitte la boutique', !((await call('/shop?action=products&slug=' + seller.shop.slug)).data || []).some(p => p.id === dress.data.id));
  const keptPhoto = await imageReq(dressItem.thumb_url);
  check('la commande garde une petite photo', keptPhoto.status === 200 && keptPhoto.type === 'image/jpeg' && keptPhoto.longest === 400, keptPhoto);
  check('le nettoyage ne l\'efface pas pendant la commande', (await admin('account_deletion_list')).success && (await imageReq(dressItem.thumb_url)).status === 200);
  const neverSold = await call('/products?action=create', { boutique_id: seller.shop.id, name: 'Jamais vendu', price: 1000, status: 'active', image_url: png(500) }, seller.jwt);
  await call('/products?action=delete', { boutique_id: seller.shop.id, id: neverSold.data.id }, seller.jwt);
  check('un produit jamais commande ne garde rien', (await fetch(API + '/image?action=item_thumb&id=' + neverSold.data.id)).status === 404);

  console.log('Lien unique boutique.myboutik.online');
  const shortGet = path => new Promise((resolve, reject) => {
    const u = new URL(API);
    require('http').get({ host: u.hostname, port: u.port, path, headers: { Host: 'boutique.myboutik.online', 'User-Agent': 'WhatsApp/2.23' } }, res => {
      let body = ''; res.on('data', c => body += c); res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, type: res.headers['content-type'] || '', body }));
    }).on('error', reject);
  });
  const withLogo = await shortGet('/' + seller.shop.slug);
  check('le lien court montre le nom et le logo de la boutique', withLogo.status === 200 && withLogo.body.includes('og:title') && withLogo.body.includes('Boutique vendeur') && withLogo.body.includes('boutique_logo'), withLogo.body.slice(0, 300));
  check('le lien court envoie vers la boutique', withLogo.body.includes('store/index.html?b=' + seller.shop.slug));
  const logoUrl = ((withLogo.body.match(/property="og:image" content="([^"]+)"/) || [])[1] || '').replace(/&amp;/g, '&');
  const logoReq = await shortGet(new URL(logoUrl || 'http://x/').pathname + new URL(logoUrl || 'http://x/').search);
  check('le logo de l\'apercu s\'affiche sur cette adresse', logoReq.status === 200 && logoReq.type.startsWith('image/'), [logoUrl, logoReq.status, logoReq.type]);
  const noLogoShop = await newSeller('sanslogo');
  const noLogo = await shortGet('/' + noLogoShop.shop.slug);
  check('sans logo, l\'image MyBoutik s\'affiche', noLogo.status === 200 && noLogo.body.includes('share-image.jpg'), noLogo.body.slice(0, 300));
  check('l\'adresse seule renvoie vers la page d\'accueil', (await shortGet('/')).status === 302);
  check('une boutique inconnue ne montre rien', (await shortGet('/boutique-qui-nexiste-pas')).status === 404);

  console.log('Plan du site pour Google');
  const sitemap = async () => (await fetch(API + '/sitemap')).text();
  const shopLoc = 'b=' + seller.shop.slug;
  check('une nouvelle boutique est publique par defaut', (await sitemap()).includes(shopLoc));
  await call('/boutiques?action=update', { id: seller.shop.id, public_listed: 0 }, seller.jwt);
  check('une boutique decochee n\'y figure plus', !(await sitemap()).includes(shopLoc));
  await call('/boutiques?action=update', { id: seller.shop.id, public_listed: 1 }, seller.jwt);
  const listed = await sitemap();
  check('une boutique publique y figure', listed.includes(shopLoc), listed.slice(0, 300));
  check('ses produits y figurent, sans erreur XML', listed.includes(shopLoc + '&amp;p=') && !/&p=/.test(listed), listed.slice(0, 300));
  check('la boutique indique son choix', (await call('/shop?action=boutique&slug=' + seller.shop.slug)).data.public_listed === 1);

  console.log('Commandes terminees');
  check('correction refusee sans motif', !(await setStatus(seller, o1.id, 'cancelled')).success);

  console.log('Administration');
  check('mauvais mot de passe refuse', (await call('/admin?action=clients_list', { password: 'faux' })).status === 403);
  check('liste des clients', (await admin('clients_list')).success);
  check('bouton de test de l\'alerte', (await admin('test_error_alert')).success);
  const mailCheck = await admin('email_check', { to: 'essai@essai.test' });
  check('le diagnostic des e-mails repond', mailCheck.success && mailCheck.data.key_present === false && mailCheck.data.test && mailCheck.data.test.code === 0, mailCheck);
  const alerts = await admin('suspicious_reviews_list');
  check('liste des avis a verifier', alerts.success && Array.isArray(alerts.data.same_phone), alerts);

  console.log("Prolongation par l'administration");
  const ext = await newSeller('prolongation');
  const extBefore = ((await admin('clients_list')).data || []).find(c => c.id === ext.userId).plan_valid_until;
  check('raison obligatoire pour une prolongation offerte', !(await admin('account_extend', { user_id: ext.userId, plan: 'pro', days: 30, mode: 'gift' })).success);
  check('duree hors liste refusee', !(await admin('account_extend', { user_id: ext.userId, plan: 'pro', days: 31, mode: 'paid' })).success);
  const gift = await admin('account_extend', { user_id: ext.userId, plan: 'pro', days: 30, mode: 'gift', reason: 'Geste commercial' });
  check('prolongation offerte', gift.success && gift.data.plan === 'pro', gift);
  check('les jours restants sont gardes', new Date(gift.data.plan_valid_until) - new Date(extBefore || 0) > 29 * 86400000, { extBefore, after: gift.data && gift.data.plan_valid_until });
  check('prolongation payee hors application', (await admin('account_extend', { user_id: ext.userId, plan: 'pro', days: 90, mode: 'paid' })).success);
  const extHistory = ((await admin('subscription_history')).data || []).filter(r => r.user_id === ext.userId).map(r => r.billing_cycle);
  check('historique : offert et paye avec son montant', extHistory.includes('gift') && extHistory.includes('paid:36000'), extHistory);

  console.log("Rappels d'abonnement et abonnement expire");
  // La date d'expiration ne se change qu'en base : psql est fourni par l'environnement de test.
  const sql = query => require('child_process').execSync('psql -h ' + (process.env.DB_HOST || '127.0.0.1') + ' -U ' + (process.env.DB_USER || 'postgres') + ' -d ' + (process.env.DB_NAME || 'myboutik_test') + ' -tAc "' + query + '"', { env: Object.assign({}, process.env, { PGPASSWORD: process.env.DB_PASS || '' }) }).toString().trim();
  const cron = action => call('/cron?action=' + action + '&key=' + encodeURIComponent(process.env.CRON_KEY || process.env.JWT_SECRET || ''));
  const remDefaults = await admin('plan_reminders_get');
  check('reglage des rappels par defaut', remDefaults.success && remDefaults.data.enabled === true && JSON.stringify(remDefaults.data.days) === '[5,1,0]' && remDefaults.data.daily_max === 150, remDefaults);
  check('etape de rappel inconnue refusee', !(await admin('plan_reminders_save', { enabled: true, days: [2], daily_max: 150 })).success);
  check('maximum hors liste refuse', !(await admin('plan_reminders_save', { enabled: true, days: [5, 1, 0], daily_max: 120 })).success);
  check('reglage enregistre', (await admin('plan_reminders_save', { enabled: true, days: [5, 1, 0], daily_max: 150 })).success);
  const soon = await newSeller('expiredemain'), gone = await newSeller('expirehier');
  sql("UPDATE users SET plan_valid_until = CURRENT_DATE + 1 + INTERVAL '12 hours' WHERE email='" + soon.email + "'");
  sql("UPDATE users SET plan_valid_until = CURRENT_DATE - 1 + INTERVAL '12 hours' WHERE email='" + gone.email + "'");
  const firstRun = await cron('plan_reminders');
  check('les rappels dus partent', firstRun.success && firstRun.data.sent === 2, firstRun);
  check('jamais deux fois le meme rappel', (await cron('plan_reminders')).data.sent === 0);
  const remList = ((await admin('plan_reminders_get')).data || {}).accounts || [];
  check('l\'administration voit les comptes concernes', remList.some(a => a.email === soon.email && a.days_left === 1) && remList.some(a => a.email === gone.email && a.days_left === -1), remList.map(a => [a.email, a.days_left]));
  check('rappels desactivables', (await admin('plan_reminders_save', { enabled: false, days: [5, 1, 0], daily_max: 150 })).success);
  sql("DELETE FROM plan_reminders");
  check('plus aucun rappel une fois desactives', (await cron('plan_reminders')).data.sent === 0);
  await admin('plan_reminders_save', { enabled: true, days: [5, 1, 0], daily_max: 150 });
  const goneShops = (await call('/boutiques?action=list', null, gone.jwt)).data || [];
  check('le tableau de bord sait que l\'abonnement a expire', goneShops.length === 1 && goneShops[0].owner_plan_expired === true, goneShops);
  const soonShop = ((await call('/boutiques?action=list', null, soon.jwt)).data || [])[0] || {};
  check('un compte a jour n\'est pas marque expire', soonShop.owner_plan_expired === false);
  check('le proprietaire recoit sa date d\'expiration pour le bandeau', Math.round((new Date(soonShop.owner_plan_valid_until) - Date.now()) / 86400000) >= 0, soonShop.owner_plan_valid_until);
  check('la boutique expiree repond par un message clair', (await call('/orders?action=list&boutique_id=' + gone.shop.id, null, gone.jwt)).status === 402);
  check('la page Abonnement reste ouverte', (await call('/billing?action=plans', null, gone.jwt)).success);

  console.log('Inscription avec un code a 6 chiffres');
  const codeMail = 'parcode@essai.test', codeMail2 = 'parcode2@essai.test', codePass = 'motdepasse-essai';
  const reg = await call('/auth?action=register', { email: codeMail, password: codePass, full_name: 'Awa Code' });
  const firstCode = reg.data && reg.data.verify_code_dev_only;
  check('un code a 6 chiffres est envoye', reg.success && /^\d{6}$/.test(firstCode || ''), reg);
  const early = await call('/auth?action=login', { email: codeMail, password: codePass });
  check('la connexion demande le code au lieu de bloquer', early.status === 403 && early.data && early.data.needs_code === true && early.data.email === codeMail, early);
  const wrongCode = firstCode === '000000' ? '111111' : '000000';
  const bad = await call('/auth?action=verify_code', { email: codeMail, code: wrongCode });
  check('un mauvais code est refuse', !bad.success && /essai/.test(bad.message), bad);
  check('changer d\'adresse exige le mot de passe', (await call('/auth?action=change_email', { email: codeMail, new_email: codeMail2, password: 'faux' })).status === 403);
  const moved = await call('/auth?action=change_email', { email: codeMail, new_email: codeMail2, password: codePass });
  const movedCode = moved.data && moved.data.verify_code_dev_only;
  check('l\'adresse corrigee recoit un nouveau code', moved.success && moved.data.email === codeMail2 && /^\d{6}$/.test(movedCode || ''), moved);
  const good = await call('/auth?action=verify_code', { email: codeMail2, code: movedCode });
  check('le bon code confirme et connecte aussitot', good.success && good.data.token && good.data.user.email === codeMail2, good);
  check('la session ouverte par le code fonctionne', (await call('/auth?action=me', null, good.data && good.data.token)).success);
  check('un code deja utilise ne sert plus', (await call('/auth?action=verify_code', { email: codeMail2, code: movedCode })).status === 409);
  const tries = await call('/auth?action=register', { email: 'essais@essai.test', password: codePass, full_name: 'Trop Essais' });
  for (let i = 0; i < 5; i++) await call('/auth?action=verify_code', { email: 'essais@essai.test', code: tries.data.verify_code_dev_only === '000000' ? '111111' : '000000' });
  check('apres 5 essais le bon code est bloque', (await call('/auth?action=verify_code', { email: 'essais@essai.test', code: tries.data.verify_code_dev_only })).status === 429);
  const unverified = ((await admin('clients_list')).data || []).find(c => c.email === 'essais@essai.test') || {};
  check('l\'administration voit l\'adresse non confirmee', unverified.email_verified === false, unverified);
  check('l\'administration confirme l\'adresse', (await admin('account_verify_email', { user_id: unverified.id })).success);
  check('le vendeur se connecte ensuite sans code', (await call('/auth?action=login', { email: 'essais@essai.test', password: codePass })).success);

  console.log("Suppression d'une seule boutique");
  const shopOwner = await newSeller('boutiqueseule');
  const shopId = shopOwner.shop.id, shopSlug = shopOwner.shop.slug;
  const askDelete = extra => call('/boutiques?action=delete', Object.assign({ id: shopId, password: shopOwner.password, confirm: 'SUPPRIMER' }, extra), shopOwner.jwt);
  check('raison obligatoire pour le vendeur', !(await askDelete({})).success);
  check('mot de passe exige', (await askDelete({ reason: 'Boutique créée pour essayer', password: 'faux' })).status === 403);
  check('rien ne change apres un refus', (await call('/shop?action=boutique&slug=' + shopSlug)).success);
  const shopDel = await askDelete({ reason: 'Boutique créée pour essayer' });
  check('la demande du vendeur est acceptee', shopDel.success, shopDel);
  check('la boutique disparait aussitot', !(await call('/shop?action=boutique&slug=' + shopSlug)).success);
  check('le compte reste actif', (await call('/auth?action=me', null, shopOwner.jwt)).success);
  check('la boutique sort de la liste du vendeur', !((await call('/boutiques?action=list', null, shopOwner.jwt)).data || []).some(b => b.id === shopId));
  check('le tableau de bord de cette boutique est ferme', !(await call('/boutiques?action=get&id=' + shopId, null, shopOwner.jwt)).success);
  check('une autre boutique peut etre creee', (await call('/boutiques?action=create', { name: 'Remplacante test', city: 'Abidjan', country: "Côte d'Ivoire" }, shopOwner.jwt)).success);
  const shopList = await admin('boutique_deletion_list');
  check('la boutique est dans la liste de l\'administration', shopList.success && shopList.data.some(b => b.id === shopId && b.deletion_reason === 'Boutique créée pour essayer'), shopList);
  check('le compte n\'est pas dans les comptes a supprimer', !((await admin('account_deletion_list')).data || []).some(a => a.id === shopOwner.userId));
  check('restauration de la boutique', (await admin('boutique_delete_cancel', { id: shopId })).success);
  check('la boutique revient', (await call('/shop?action=boutique&slug=' + shopSlug)).success);
  check('raison obligatoire pour l\'administration', !(await admin('boutique_delete_start', { id: shopId })).success);
  check('suppression par l\'administration', (await admin('boutique_delete_start', { id: shopId, reason: 'Arnaque ou fraude' })).success);
  check('effacement sans le mot refuse', !(await admin('boutique_delete_now', { id: shopId, confirm: 'non' })).success);
  check('effacement definitif de la boutique', (await admin('boutique_delete_now', { id: shopId, confirm: 'SUPPRIMER' })).success);
  check('la boutique n\'existe plus', !(await call('/shop?action=products&slug=' + shopSlug)).success);
  check('le vendeur peut toujours se connecter', (await call('/auth?action=login', { email: shopOwner.email, password: shopOwner.password })).success);
  check('sa boutique remplacante est intacte', ((await call('/boutiques?action=list', null, shopOwner.jwt)).data || []).some(b => b.name === 'Remplacante test'));

  console.log('Suppression de compte');
  const victim = await newSeller('asupprimer');
  const other = await newSeller('autre');
  const victimOrder = await order(victim, '+225 07 44 55 66 77', 'Client Test');
  const victimPhoto = await call('/products?action=create', { boutique_id: victim.shop.id, name: 'Photo supprimee', price: 1000, status: 'active', image_url: png(500) }, victim.jwt);
  const victimThumb = JSON.parse(await (await fetch(API + '/shop?action=products&slug=' + victim.shop.slug)).text()).data.find(p => p.id === victimPhoto.data.id).thumb_url;
  check('photo disponible avant la suppression', (await imageReq(victimThumb)).status === 200);
  check('mot de confirmation exige', !(await call('/auth?action=delete_account', { password: victim.password, confirm: 'non' }, victim.jwt)).success);
  check('mot de passe exige', (await call('/auth?action=delete_account', { password: 'faux', confirm: 'SUPPRIMER' }, victim.jwt)).status === 403);
  check('rien ne change apres un refus', (await call('/shop?action=boutique&slug=' + victim.shop.slug)).success);
  const del = await call('/auth?action=delete_account', { password: victim.password, confirm: 'SUPPRIMER' }, victim.jwt);
  check('la demande est acceptee', del.success, del);
  check('la boutique disparait aussitot', !(await call('/shop?action=boutique&slug=' + victim.shop.slug)).success);
  check('la session est coupee', !(await call('/auth?action=me', null, victim.jwt)).success);
  check('la connexion est refusee', (await call('/auth?action=login', { email: victim.email, password: victim.password })).status === 403);
  check('une boutique ne se reactive pas seule', !(await admin('boutique_set_status', { id: victim.shop.id, status: 'active' })).success);
  const pending = await admin('account_deletion_list');
  check('le compte est dans la liste', pending.success && pending.data.some(a => a.id === victim.userId), pending);
  check('restauration', (await admin('account_delete_cancel', { user_id: victim.userId })).success);
  check('la boutique revient', (await call('/shop?action=boutique&slug=' + victim.shop.slug)).success);
  check('la connexion revient', (await call('/auth?action=login', { email: victim.email, password: victim.password })).success);
  check('raison obligatoire pour l\'administration', !(await admin('account_delete_start', { user_id: victim.userId })).success);
  check('suppression par l\'administration', (await admin('account_delete_start', { user_id: victim.userId, reason: 'Compte de test ou inutilise' })).success);
  const withReason = await admin('account_deletion_list');
  check('la raison est gardee', withReason.data.find(a => a.id === victim.userId)?.deletion_reason === 'Compte de test ou inutilise', withReason);
  check('effacement sans le mot refuse', !(await admin('account_delete_now', { user_id: victim.userId, confirm: 'non' })).success);
  const erased = await admin('account_delete_now', { user_id: victim.userId, confirm: 'SUPPRIMER' });
  check('effacement definitif', erased.success, erased);
  check('la photo n\'est plus servie', (await imageReq(victimThumb)).status === 404);
  check('le compte n\'existe plus', (await call('/auth?action=login', { email: victim.email, password: victim.password })).status === 401);
  check('la commande n\'est plus trouvable', !(await call('/shop?action=track_order', { slug: victim.shop.slug, ref: victimOrder.ref, phone: '+225 07 44 55 66 77' })).success);
  check('les autres boutiques restent intactes', (await call('/shop?action=boutique&slug=' + other.shop.slug)).success && (await call('/shop?action=boutique&slug=' + seller.shop.slug)).success);
  check('les avis des autres restent', (await reviews(seller)).length === 1);
  check('les photos des autres restent', (await imageReq(changed.thumb_url)).status === 200);

  console.log('\n' + passed + ' reussis, ' + failed + ' en echec');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error((process.env.GITHUB_ACTIONS ? '::error::' : '') + 'Le test s\'est arrete : ' + String(e.stack).replace(/\n/g, ' | ').slice(0, 600)); process.exit(1); });
