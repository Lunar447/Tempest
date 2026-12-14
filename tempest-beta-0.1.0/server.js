const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = __dirname;
const PORT = Number(process.env.PORT || 4173);
const cache = new Map();
const TTL = 60_000;
const HOST = process.env.HOST || '127.0.0.1'; // set HOST=0.0.0.0 to share on your network or when hosting
const PUBLIC_FILES = new Set(['/manifest.json', '/icon-180.png', '/icon-192.png', '/icon-512.png', '/index.html','/app.js','/style.css','/favicon.ico']);
const MIME = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.json':'application/json','.webmanifest':'application/manifest+json','.woff2':'font/woff2','.jpg':'image/jpeg','.webp':'image/webp'};
const MAX_CACHE = 300, inflight = new Map();
async function cached(key, url, headers={}, asText=false, ttl=TTL) {
  const entry = cache.get(key);
  if (entry && Date.now()-entry.time < ttl) return entry.data;
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    try {
      const response = await fetch(url, {headers, signal:AbortSignal.timeout(18000)});
      if (!response.ok) { const detail=await response.text(); throw new Error(`${response.status} ${response.statusText}${detail?`: ${detail.slice(0,500)}`:''}`); }
      const data = asText ? await response.text() : await response.json();
      cache.delete(key); cache.set(key, {time:Date.now(), data});
      while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
      return data;
    } catch (error) {
      // Upstream hiccup: prefer slightly stale data over an error, but never very stale.
      if (entry && Date.now()-entry.time < Math.max(ttl*3, 5*60_000)) return entry.data;
      throw error;
    } finally { inflight.delete(key); }
  })();
  inflight.set(key, job);
  return job;
}
async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/api/stations') {
    try {
      const data = await cached('stations', 'https://aviationweather.gov/api/data/metar?bbox=-90,-180,90,180&format=geojson&hours=2', {'User-Agent':'Tempest Weather Beta/0.1 (local prototype)','Accept':'application/geo+json'});
      res.writeHead(200, {'Content-Type':'application/geo+json; charset=utf-8','Cache-Control':'public, max-age=60','Access-Control-Allow-Origin':'*'}); res.end(JSON.stringify(data));
    } catch (error) { res.writeHead(502, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify({error:'Station observations are temporarily unavailable.', detail:error.message})); }
    return;
  }
  if (url.pathname === '/api/nwr-stations') {
    try {
      const sourceText = await cached('nwr-stations', 'https://www.weather.gov/source/nwr/JS/ccl-data.js', {'User-Agent':'Tempest Weather Beta/0.1 (local prototype)','Accept':'text/javascript'}, true, 6*3600e3);
      const sourceMatch = sourceText.match(/var\s+cclData\s*=\s*(\[[\s\S]*?\]);/);
      if (!sourceMatch) throw new Error('NWS transmitter data format was not recognized.');
      const source = JSON.parse(sourceMatch[1]);
      const features = source.map(station => ({
        type:'Feature',
        geometry:{type:'Point',coordinates:[Number(station.lon),Number(station.lat)]},
        properties:{callsign:station.callsign,site:station.sitename,location:station.siteloc,frequency:station.freq,status:station.status,power:station.power,wfo:station.wfo,counties:(station.counties||[]).map(c=>c.county).filter(Boolean)}
      })).filter(feature => Number.isFinite(feature.geometry.coordinates[0]) && Number.isFinite(feature.geometry.coordinates[1]));
      const data = {type:'FeatureCollection',features};
      res.writeHead(200, {'Content-Type':'application/geo+json; charset=utf-8','Cache-Control':'public, max-age=3600','Access-Control-Allow-Origin':'*'}); res.end(JSON.stringify(data));
    } catch (error) { res.writeHead(502, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify({error:'NWS transmitter stations are temporarily unavailable.', detail:error.message})); }
    return;
  }
  if (url.pathname === '/api/cameras') {
    const json = (code, body) => { res.writeHead(code, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(body)); };
    const key = process.env.TRIPCHECK_KEY; // stays on the server
    if (!key) return json(503, {error:'Set TRIPCHECK_KEY, then restart the server.'});
    try {
      const data = await cached('tripcheck-cameras', 'https://api.odot.state.or.us/tripcheck/Cctv/Inventory', {'Ocp-Apim-Subscription-Key':key,'Accept':'application/json'}, false, 6*60*60*1000);
      json(200, (data.CCTVInventoryRequest || []).map(c => ({name:c['device-name'], lat:c.latitude, lon:c.longitude, url:c['cctv-url']})));
    } catch (error) { json(502, {error:'TripCheck cameras are unavailable. Check your key.'}); }
    return;
  }
  if (url.pathname === '/api/outlooks') {
    try {
      const days = await Promise.all([1,2,3].map(d => cached(`spc-${d}`, `https://www.spc.noaa.gov/products/outlook/day${d}otlk_cat.nolyr.geojson`, {'User-Agent':'Tempest Weather Beta/0.1 (local prototype)'})));
      res.writeHead(200, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(days));
    } catch (error) { res.writeHead(502, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Outlooks are unavailable.'})); }
    return;
  }
  if (url.pathname === '/api/alerts') {
    try {
      const data = await cached('alerts', 'https://api.weather.gov/alerts/active?status=actual&message_type=alert,update', {'User-Agent':'Tempest Weather Beta/0.1 (local prototype)','Accept':'application/geo+json'});
      res.writeHead(200, {'Content-Type':'application/geo+json; charset=utf-8','Cache-Control':'public, max-age=60','Access-Control-Allow-Origin':'*'}); res.end(JSON.stringify(data));
    } catch (error) { res.writeHead(502, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify({error:'NWS alerts are temporarily unavailable.', detail:error.message})); }
    return;
  }
  if (url.pathname === '/api/radar-sites') {
    try {
      const [catalog,nws]=await Promise.all([
        cached('world-radar-catalog','https://raw.githubusercontent.com/rainviewer/weather-radar-database/master/weather-radar-database.json',{'User-Agent':'Tempest Weather Beta/0.1','Accept':'application/json'},false,12*3600e3),
        cached('radar-sites-nws','https://opengeo.ncep.noaa.gov/geoserver/nws/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=nws:radar_sites&outputFormat=application%2Fjson',{'User-Agent':'Tempest Weather Beta/0.1','Accept':'application/json'},false,6*3600e3)
      ]);
      const nwsById=new Map((nws.features||[]).map(f=>[String(f.properties?.rda_id||'').toUpperCase(),f.properties||{}]));
      const features=(catalog||[]).filter(r=>Number.isFinite(Number(r.latitude))&&Number.isFinite(Number(r.longitude))).map(r=>{
        const id=String(r.id||'').toUpperCase(),local=nwsById.get(id);
        return {type:'Feature',geometry:{type:'Point',coordinates:[Number(r.longitude),Number(r.latitude)]},properties:{id,country:r.country||'',state:r.state||'',location:r.location||id,status:Number(r.status)===1?'operational':'inactive',maxRange:r.max_range,band:r.antenna?.band||'',polarization:r.antenna?.polarization||'',startYear:r.station?.start_year||null,wfo:local?.wfo_id||'',elevationM:local?.elevmeter||r.antenna?.height||null,nwsProductsAvailable:Boolean(local)}};
      });
      const data={type:'FeatureCollection',features};
      res.writeHead(200, {'Content-Type':'application/geo+json; charset=utf-8','Cache-Control':'public, max-age=3600'}); res.end(JSON.stringify(data));
    } catch (error) { res.writeHead(502, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify({error:'NWS radar sites are temporarily unavailable.', detail:error.message})); }
    return;
  }
  if (url.pathname === '/api/radar-times') {
    const site = (url.searchParams.get('site') || '').toLowerCase();
    const product = (url.searchParams.get('product') || '').toLowerCase();
    const products = new Set(['sr_bref','sr_bvel','bdhc','boha','bdsa']);
    if (!/^[a-z]{4}$/.test(site) || !products.has(product)) { res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Choose a valid NWS radar site and product.'})); return; }
    try {
      const xml = await cached(`radar-times:${site}:${product}`, `https://opengeo.ncep.noaa.gov/geoserver/${site}/ows?service=wms&version=1.3.0&request=GetCapabilities`, {'User-Agent':'Tempest Weather Beta/0.1','Accept':'application/xml'}, true);
      const layerAt = xml.indexOf(`<Name>${site}_${product}</Name>`);
      if (layerAt < 0) throw new Error('This product is not available for the selected radar.');
      const layerEnd = xml.indexOf('</Layer>', layerAt);
      const layerXml = xml.slice(layerAt, layerEnd < 0 ? undefined : layerEnd);
      const match = layerXml.match(/<Dimension\s+name="time"[^>]*>([^<]+)<\/Dimension>/i);
      let times = match ? match[1].split(',').map(value=>value.trim()).filter(Boolean) : [];
      if (times.length && Date.now()-new Date(times[times.length-1]).getTime()>90*60*1000) times=[];
      res.writeHead(200, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'public, max-age=60'}); res.end(JSON.stringify({times}));
    } catch (error) { res.writeHead(502, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify({error:'Radar scans are temporarily unavailable.', detail:error.message})); }
    return;
  }
  if (url.pathname === '/api/radar-sample') {
    const site=(url.searchParams.get('site')||'').toLowerCase(),product=(url.searchParams.get('product')||'').toLowerCase();
    const time=url.searchParams.get('time')||'',lon=Number(url.searchParams.get('lon')),lat=Number(url.searchParams.get('lat'));
    const products=new Set(['sr_bref','sr_bvel','bdhc','boha','bdsa']);
    if(!/^[a-z]{4}$/.test(site)||!products.has(product)||!Number.isFinite(lon)||lon < -180||lon > 180||!Number.isFinite(lat)||lat < -85||lat > 85||!Number.isFinite(Date.parse(time))){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'Choose a valid radar point and scan.'}));return;}
    try{
      // The NWS radar rasters use a 0.00135° grid. A 256 px sample window at
      // that resolution returns the actual raster color at the cursor without
      // asking GeoServer to render the entire 7,407 px radar image.
      const size=256,half=0.00135*size/2,layer=`${site}_${product}`;
      const params=new URLSearchParams({service:'WMS',version:'1.1.1',request:'GetFeatureInfo',layers:layer,query_layers:layer,styles:'',srs:'EPSG:4326',format:'image/png',bbox:`${lon-half},${lat-half},${lon+half},${lat+half}`,width:String(size),height:String(size),x:String(size/2),y:String(size/2),info_format:'application/json',feature_count:'1',time});
      const response=await fetch(`https://opengeo.ncep.noaa.gov/geoserver/${site}/ows?${params}`,{headers:{'User-Agent':'Tempest Weather Beta/0.1','Accept':'application/json'},signal:AbortSignal.timeout(9000)});
      if(!response.ok)throw new Error(`NWS returned ${response.status}`);
      const result=await response.json(),properties=result.features?.[0]?.properties||null;
      const sample={};for(const key of ['RED_BAND','GREEN_BAND','BLUE_BAND','ALPHA_BAND','GRAY_INDEX','GRAY_BAND'])if(properties?.[key]!==undefined)sample[key.toLowerCase()]=Number(properties[key]);
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify({sample:Object.keys(sample).length?sample:null,site:site.toUpperCase(),product,time}));
    }catch(error){res.writeHead(502,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({error:'Radar readout is temporarily unavailable.'}));}
    return;
  }
  if (url.pathname === '/api/model-grid') {
    const model=(url.searchParams.get('model')||'hrrr').toLowerCase();
    const points=(url.searchParams.get('points')||'').split(';').map(pair=>pair.split(',').map(Number));
    if(!['hrrr','ecmwf'].includes(model)||!points.length||points.length>64||points.some(([lat,lon])=>!Number.isFinite(lat)||lat < -85||lat > 85||!Number.isFinite(lon)||lon < -180||lon > 180)){
      res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'Choose a supported model and valid map points.'}));return;
    }
    const lats=points.map(p=>p[0]),lons=points.map(p=>p[1]);
    const params=new URLSearchParams({latitude:lats.join(','),longitude:lons.join(','),hourly:'temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,visibility',forecast_days:'3',temperature_unit:'fahrenheit',wind_speed_unit:'mph',timezone:'UTC'});
    const endpoint=model==='hrrr'?'https://api.open-meteo.com/v1/gfs':'https://api.open-meteo.com/v1/ecmwf';
    if(model==='hrrr')params.set('models','ncep_hrrr_conus');
    try{
      const data=await cached(`model-grid:${model}:${params}`,`${endpoint}?${params}`,{'User-Agent':'Tempest Weather Beta/0.1 (local prototype)','Accept':'application/json'},false,15*60e3);
      const locations=Array.isArray(data)?data:[data];
      const result=locations.map((item,index)=>({latitude:item.latitude??lats[index],longitude:item.longitude??lons[index],hourly:item.hourly||{}}));
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'public, max-age=300'});res.end(JSON.stringify({model,locations:result}));
    }catch(error){res.writeHead(502,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({error:'Model guidance is temporarily unavailable.',detail:error.message}));}
    return;
  }
  if (url.pathname === '/api/storms') {
    try{
      const html=await cached('probsevere-index','https://mrms.ncep.noaa.gov/ProbSevere/PROBSEVERE/',{'User-Agent':'Tempest Weather Beta/0.1','Accept':'text/html'},true);
      const names=[...html.matchAll(/href="(MRMS_PROBSEVERE_\d{8}_\d{6}\.json)"/g)].map(match=>match[1]).sort();
      if(!names.length)throw new Error('No current storm objects were listed.');
      const latest=names.slice(-8),snapshots=await Promise.all(latest.map(name=>cached(`probsevere:${name}`,`https://mrms.ncep.noaa.gov/ProbSevere/PROBSEVERE/${name}`,{'User-Agent':'Tempest Weather Beta/0.1','Accept':'application/geo+json'})));
      const newest=snapshots.at(-1),tracks=new Map();
      snapshots.forEach((snapshot,index)=>{const time=snapshot.validTime||snapshot.productionTime||latest[index];for(const feature of snapshot.features||[]){const id=String(feature.properties?.ID??feature.properties?.Id??feature.properties?.id??'');if(!id||feature.geometry?.type!=='Polygon')continue;const ring=feature.geometry.coordinates?.[0]||[];if(!ring.length)continue;const center=ring.slice(0,-1).reduce((acc,point)=>[acc[0]+point[0],acc[1]+point[1]],[0,0]).map(value=>value/(ring.length-1));if(!tracks.has(id))tracks.set(id,[]);tracks.get(id).push({center,time});}});
      const trackFeatures=[...tracks].filter(([,points])=>points.length>1).map(([id,points])=>({type:'Feature',geometry:{type:'LineString',coordinates:points.map(point=>point.center)},properties:{id,firstSeen:points[0].time,lastSeen:points.at(-1).time,observations:points.length}}));
      res.writeHead(200,{'Content-Type':'application/geo+json; charset=utf-8','Cache-Control':'public, max-age=120'});res.end(JSON.stringify({type:'FeatureCollection',validTime:newest.validTime||newest.productionTime||'',features:newest.features||[],tracks:{type:'FeatureCollection',features:trackFeatures}}));
    }catch(error){res.writeHead(502,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({error:'Storm-cell data is temporarily unavailable.',detail:error.message}));}
    return;
  }
  if (url.pathname === '/api/outages') {
    try {
      const [outageMap,counties]=await Promise.all([
        cached('massoutage-map','https://massoutage.com/api/v1/live/map',{'User-Agent':'Tempest Weather Beta/0.1','Accept':'application/json'},false,5*60e3),
        cached('us-county-boundaries','https://raw.githubusercontent.com/plotly/datasets/master/geojson-counties-fips.json',{'User-Agent':'Tempest Weather Beta/0.1','Accept':'application/geo+json'},false,24*3600e3)
      ]);
      const values=outageMap.data?.counties||{};
      const features=(counties.features||[]).filter(feature=>values[String(feature.id||'').padStart(5,'0')]).map(feature=>{
        const fips=String(feature.id||'').padStart(5,'0'),row=values[fips];
        return {type:'Feature',geometry:feature.geometry,properties:{fips,customersOut:Number(row[0])||0,pctOut:Number(row[1])||null,band:Number(row[3]),magnitude:Number(row[4]),over:Number(row[5])===1,customers:Number(row[6])||null}};
      });
      res.writeHead(200, {'Content-Type':'application/geo+json; charset=utf-8','Cache-Control':'public, max-age=300','Access-Control-Allow-Origin':'*'});
      res.end(JSON.stringify({type:'FeatureCollection',generatedAt:outageMap.data?.generated_at||null,features}));
    } catch(error) { res.writeHead(502, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify({error:'Power outage data is temporarily unavailable.'})); }
    return;
  }
  let requestPath;
  try { requestPath = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname); }
  catch { res.writeHead(400); res.end('Bad request'); return; }
  if (requestPath.includes('\0')) { res.writeHead(400); res.end('Bad request'); return; }
  const filename = path.resolve(ROOT, `.${requestPath}`);
  if (!filename.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end('Forbidden'); return; }
  // Only serve the front-end files, not server.js, package.json, .env, etc.
  if (!PUBLIC_FILES.has(requestPath) && !filename.startsWith(path.join(ROOT, 'assets') + path.sep)) { res.writeHead(404); res.end('Not found'); return; }
  fs.readFile(filename, (error, data) => {
    if (error) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, {'Content-Type':MIME[path.extname(filename)] || 'application/octet-stream','Cache-Control':'no-cache'}); res.end(data);
  });
}
// gzip text responses so visitors download much less
const zlib = require('node:zlib');
function compress(req, res) {
  if (!/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return;
  const writeHead = res.writeHead.bind(res), end = res.end.bind(res);
  let status = 200, headers = {};
  res.writeHead = (code, value = {}) => { status = code; headers = value; return res; };
  res.end = body => {
    const send = (data, extra = {}) => { writeHead(status, {...headers, ...extra}); end(data); };
    if (!body || !/json|text|javascript/.test(headers['Content-Type'] || '')) return send(body);
    zlib.gzip(body, (error, zipped) => error ? send(body) : send(zipped, {'Content-Encoding':'gzip', 'Vary':'Accept-Encoding'}));
  };
}
const server = http.createServer((req, res) => {
  compress(req, res);
  handle(req, res).catch(error => {
    console.error('Request failed:', error);
    if (!res.headersSent) res.writeHead(500, {'Content-Type':'application/json'});
    if (!res.writableEnded) res.end(JSON.stringify({error:'Internal server error.'}));
  });
});
server.listen(PORT, HOST, () => console.log(`Tempest beta ready at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));
