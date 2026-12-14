import * as L from 'leaflet';

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const map = L.map('map', {zoomControl:false, worldCopyJump:true, minZoom:2, maxZoom:11, preferCanvas:true}).setView([22, -18], 2.05);
map.createPane('baseMapPane').style.zIndex=200;
L.TileLayer.mergeOptions({updateWhenZooming:false,keepBuffer:4});
map.createPane('placeLabelsPane');Object.assign(map.getPane('placeLabelsPane').style,{zIndex:430,pointerEvents:'none'});
// pre-styled raster tiles: no CSS filter or WebGL label layer to redraw while dragging
const esri=(service,pane='baseMapPane')=>L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`,{pane,maxZoom:19,maxNativeZoom:16,attribution:'Tiles © Esri'});
const baseMaps={
  streets:L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{pane:'baseMapPane',maxZoom:19,attribution:'© OpenStreetMap contributors'}),
  light:L.layerGroup([esri('Canvas/World_Light_Gray_Base'),esri('Canvas/World_Light_Gray_Reference','placeLabelsPane')]),
  dark:L.layerGroup([esri('Canvas/World_Dark_Gray_Base'),esri('Canvas/World_Dark_Gray_Reference','placeLabelsPane')]),
  satellite:L.layerGroup([esri('World_Imagery'),esri('Reference/World_Boundaries_and_Places','placeLabelsPane')])
};
let activeBaseMap='streets';baseMaps[activeBaseMap].addTo(map);
map.getPane('baseMapPane').classList.add('base-style-streets');
map.createPane('radarPane').style.zIndex=350;

const radarLayer = L.tileLayer('',{pane:'radarPane',opacity:.68,maxZoom:11,maxNativeZoom:7,tileSize:256,zIndex:240,attribution:'Weather radar © <a href="https://www.rainviewer.com/" target="_blank" rel="noreferrer">RainViewer</a>'});
let radarFrames=[];
let mosaicRadarFrames=[];
let radarIndex=0;
let radarTimer=null;
let radarEnabled=true;
const radarSitesLayer = L.layerGroup().addTo(map);
const stationLayer = L.layerGroup();
const stationRenderer = L.canvas({padding:.5}); // thousands of METAR dots: canvas instead of SVG
const nwrLayer = L.layerGroup();
const modelGridLayer = L.layerGroup();
const towerRangeLayer = L.layerGroup();
let stormCellLayer=L.geoJSON(null,{style:styleStormCell,onEachFeature:bindStormCell,coordsToLatLng:coords=>L.latLng(coords[1],coords[0])});
const stormCellHitLayer=L.layerGroup();
let stormTrackLayer=L.geoJSON(null,{style:()=>({color:'#ab6cf0',weight:3,opacity:.86,dashArray:'7 6'}),onEachFeature:(feature,layer)=>layer.bindTooltip(`Recent movement · cell ${escapeHTML(feature.properties?.id||'')}`)});
let lightningLayer=L.layerGroup();
let outageLayer=L.geoJSON(null,{style:styleOutage,onEachFeature:bindOutage,coordsToLatLng:coords=>L.latLng(coords[1],coords[0])});
let stationsEnabled=false,nwrEnabled=false;
let rangeRingsEnabled=false,tornadoesEnabled=false,stormCellsEnabled=false,stormTracksEnabled=false,lightningEnabled=false,outagesEnabled=false,modelEnabled=false,modelRequest=null,modelRefreshTimer=null,stormRefreshTimer=null,outageRefreshTimer=null;
let stormData=null,outageData=null,modelData=null,modelCode='hrrr',modelVariable='wind',modelHour=0,compositeFrameIndex=-1,windBarbsEnabled=true;
let radarSites = [];
let currentRadarSite = null;
let siteRadarFrames = [];
let siteRadarLayer = null;
let alertLayer = L.geoJSON(null, {style:styleAlert, smoothFactor:2, onEachFeature:bindAlert, coordsToLatLng:coords=>L.latLng(coords[1],coords[0])}).addTo(map);
let tornadoLayer = L.geoJSON(null, {style:feature=>({color:'#f04465',weight:2.5,opacity:1,fillColor:'#ed4765',fillOpacity:.22}),onEachFeature:bindAlert,coordsToLatLng:coords=>L.latLng(coords[1],coords[0])});
let stations = [],stationsLoadedAt=0;
let nwrStations = [];
let alerts = [];
let toastTimer;
let probeTimer=null,probeRequest=null,probePoint=null,lastProbeKey='';
let userLocationLayer=null;
let pickerMode='center',timeFormat='12',mapRegion='auto',popupMode='list',popupDragEnabled=false,darkMode=false,styleBeforeDark='streets';
let activeAlertPopup=null,alertPopupFeatures=[],alertPopupIndex=0;
const severityOrder = {Extreme:0, Severe:1, Moderate:2, Minor:3, Unknown:4};
function escapeHTML(value='') { return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function clockOptions(extra={}) { return {...extra,hour:extra.hour||'numeric',minute:extra.minute||'2-digit',hourCycle:timeFormat==='24'?'h23':'h12'}; }
function prettyTime(value) { if(!value) return 'Time unavailable'; const date=new Date(value); return Number.isNaN(+date)?'Time unavailable':new Intl.DateTimeFormat(undefined,clockOptions({month:'short',day:'numeric'})).format(date); }
function clockTime(value) { return new Intl.DateTimeFormat(undefined,clockOptions()).format(value instanceof Date?value:new Date(value)); }
function radarFrameUrl(frame) { return `${frame.host}${frame.path}/256/{z}/{x}/{y}/2/1_0.png`; }
function radarFrameLabel(frame) { return clockTime(frame.time*1000); }
function setRadarFrame(index) {
  if(!radarFrames.length)return;
  radarIndex=Math.max(0,Math.min(radarFrames.length-1,index));
  const frame=radarFrames[radarIndex];
  holdFrame(currentRadarSite&&siteRadarLayer?siteRadarLayer:radarLayer);
  if(currentRadarSite && siteRadarLayer) siteRadarLayer.setParams({time:frame});
  else radarLayer.setUrl(radarFrameUrl(frame));
  $('#radarSlider').value=String(radarIndex);
  $('#radarTime').textContent=currentRadarSite?clockTime(frame):radarFrameLabel(frame);
  $('#scaleTime').textContent=$('#radarTime').textContent;
  $('#radarLive').textContent=radarIndex===radarFrames.length-1?'LIVE':'PAST';
  lastProbeKey='';if($('#probeSetting')?.checked&&pickerMode==='center')requestAnimationFrame(sampleMapCenter);
}
function stopRadar(){if(radarTimer){clearInterval(radarTimer);radarTimer=null;}$('#radarPlay').textContent='▶';$('#radarPlay').classList.remove('playing');$('#radarPlay').setAttribute('aria-label','Play radar animation');}
function toggleRadarPlayback(){if(radarTimer){stopRadar();return;}if(radarIndex>=radarFrames.length-1)setRadarFrame(0);$('#radarPlay').textContent='Ⅱ';$('#radarPlay').classList.add('playing');$('#radarPlay').setAttribute('aria-label','Pause radar animation');radarTimer=setInterval(()=>{if(radarIndex>=radarFrames.length-1){stopRadar();return;}setRadarFrame(radarIndex+1);},850);}
async function loadRadar(){
  try{
    const data=await getJSON('https://api.rainviewer.com/public/weather-maps.json');
    const frames=data.radar?.past||[];if(!frames.length)throw new Error('No recent radar frames');
    mosaicRadarFrames=frames.map(frame=>({...frame,host:data.host}));
    if(!currentRadarSite||!siteRadarLayer){radarFrames=mosaicRadarFrames;$('#radarSlider').max=String(radarFrames.length-1);radarLayer.setUrl(radarFrameUrl(radarFrames[radarFrames.length-1]));setRadarFrame(radarFrames.length-1);}
    if(modelEnabled&&modelVariable==='composite'){if(compositeFrameIndex<0)compositeFrameIndex=mosaicRadarFrames.length-1;syncCompositeTimeline();applyCompositeFrame();}
    if((radarEnabled&&(!currentRadarSite||!siteRadarLayer)||modelEnabled&&modelVariable==='composite')&&!map.hasLayer(radarLayer))radarLayer.addTo(map);
  }catch(error){$('#radarTime').textContent='Radar temporarily unavailable';$('#radarLive').textContent='OFFLINE';$('#radarLive').classList.add('radar-error');}
}
const radarProducts={sr_bref:'Reflectivity',sr_bvel:'Velocity',bdhc:'Precipitation type',boha:'1-hour rainfall',bdsa:'Storm total rainfall'};
function renderRadarSites(data){
  radarSitesLayer.clearLayers();radarSites=(data.features||[]).filter(f=>f.geometry?.coordinates?.length===2&&f.properties?.id);
  const select=$('#radarSiteSelect');select.replaceChildren(new Option('Global mosaic',''));
  radarSites.forEach(feature=>{const p=feature.properties;const [lon,lat]=feature.geometry.coordinates;select.add(new Option(`${p.id} · ${p.location||p.country}`,p.id));const marker=L.marker([lat,lon],{icon:radarSiteIcon(feature),keyboard:true,title:`${p.id} radar site`});marker.on('click',()=>chooseRadarSite(p.id,true));feature._marker=marker;});refreshRadarSiteIcons();
  select.value=currentRadarSite?.properties.id||'';
  updateMapCount();
}
function updateMapCount(){const isWeather=stationsEnabled;$('#mapStatLabel').textContent=isWeather?'weather stations':'radar sites';$('#mapStationCount').textContent=isWeather?(stations.length?stations.length.toLocaleString():'Loading'):radarSites.length.toLocaleString();}
function radarSiteIcon(feature){const p=feature.properties,color=p.nwsProductsAvailable?'#536fc4':p.status==='operational'?'#28775f':'#727d8c',compact=map.getZoom()<5,selected=currentRadarSite?.properties.id===p.id;return L.divIcon({className:`radar-id-marker${compact?' compact':''}${selected?' selected':''}`,html:`<span style="--site-color:${color}">${compact?'':escapeHTML(p.id)}</span>`,iconSize:compact?[12,12]:[38,18],iconAnchor:compact?[6,6]:[19,9]});}
// zoomed out: cheap canvas dots. zoomed in: labeled markers, only for sites near the screen
function refreshRadarSiteIcons(){const compact=map.getZoom()<5,near=map.getBounds().pad(.3);radarSites.forEach(feature=>{const m=feature._marker;if(!m)return;const p=feature.properties,selected=currentRadarSite?.properties.id===p.id,at=m.getLatLng();if(!feature._dot)feature._dot=L.circleMarker(at,{bubblingMouseEvents:false,weight:1.5,color:'#fff',fillOpacity:1}).bindTooltip(escapeHTML(p.id)).on('click',()=>chooseRadarSite(p.id,true));const show=compact?feature._dot:near.contains(at)?m:null;[m,feature._dot].forEach(layer=>{if(layer!==show)radarSitesLayer.removeLayer(layer);});if(!show)return;if(compact)show.setRadius(selected?7:4).setStyle({color:selected?'#ffd45a':'#fff',fillColor:p.nwsProductsAvailable?'#536fc4':p.status==='operational'?'#28775f':'#727d8c'});else if(feature._iconKey!==String(selected)){feature._iconKey=String(selected);m.setIcon(radarSiteIcon(feature));}if(!radarSitesLayer.hasLayer(show))radarSitesLayer.addLayer(show);if(compact&&map.hasLayer(radarSitesLayer))show.bringToFront();});}
map.on('moveend',refreshRadarSiteIcons);
// keep the previous radar frame on screen until the next one has loaded (no flashing)
let ghost=null,ghostTimer=null,ghostDone=null;
function holdFrame(layer){ghostDone?.();const el=layer.getContainer?.();if(!el||!layer._map)return;ghost=el.cloneNode(true);el.parentNode.appendChild(ghost);el.style.opacity=0;ghostDone=()=>{clearTimeout(ghostTimer);layer.off('load',ghostDone);el.style.opacity=layer.options.opacity;ghost?.remove();ghost=null;ghostDone=null;};layer.once('load',ghostDone);ghostTimer=setTimeout(ghostDone,800);}
async function chooseRadarSite(id,moveMap=false){
  const site=radarSites.find(f=>f.properties.id===id);if(!site){currentRadarSite=null;refreshRadarSiteIcons();updateTowerRange();$('#radarSiteSelect').value='';if(siteRadarLayer)map.removeLayer(siteRadarLayer);siteRadarLayer=null;radarFrames=mosaicRadarFrames;$('#radarProductSelect').disabled=true;$('#radarTitle').textContent='PRECIPITATION RADAR';if(radarFrames.length){$('#radarSlider').max=String(radarFrames.length-1);setRadarFrame(radarFrames.length-1);if(radarEnabled)radarLayer.addTo(map);}else loadRadar();return;}
  currentRadarSite=site;const p=site.properties;$('#radarSiteSelect').value=p.id;refreshRadarSiteIcons();updateTowerRange();
  if(moveMap){const [lon,lat]=site.geometry.coordinates;map.flyTo([lat,lon],Math.max(6,map.getZoom()),{duration:.65});}
  map.removeLayer(radarLayer);if(siteRadarLayer)map.removeLayer(siteRadarLayer);siteRadarLayer=null;
  if(!p.nwsProductsAvailable){$('#radarProductSelect').disabled=true;radarFrames=mosaicRadarFrames;$('#radarTitle').textContent=`GLOBAL RADAR · ${p.id}`;if(radarFrames.length){$('#radarSlider').max=String(radarFrames.length-1);setRadarFrame(radarFrames.length-1);if(radarEnabled)radarLayer.addTo(map);}else loadRadar();showToast('Showing global mosaic; this site has no individual feed here.');return;}
  $('#radarProductSelect').disabled=false;
  await loadSiteRadar();
}
async function loadSiteRadar(){
  if(!currentRadarSite)return;
  const siteId=currentRadarSite.properties.id,id=siteId.toLowerCase(),product=$('#radarProductSelect').value;
  $('#radarTime').textContent='Loading scans…';$('#radarLive').textContent='NWS';
  try{
    const result=await getJSON(`/api/radar-times?site=${encodeURIComponent(id)}&product=${encodeURIComponent(product)}`);
    if(currentRadarSite?.properties.id!==siteId||$('#radarProductSelect').value!==product)return;
    siteRadarFrames=result.times||[];if(!siteRadarFrames.length)throw new Error('No recent scans');
    radarFrames=siteRadarFrames;$('#radarSlider').max=String(radarFrames.length-1);
    const layerName=`${id}_${product}`;const url=`https://opengeo.ncep.noaa.gov/geoserver/${id}/ows`;
    if(siteRadarLayer)map.removeLayer(siteRadarLayer);
    siteRadarLayer=L.tileLayer.wms(url,{pane:'radarPane',layers:layerName,format:'image/png',transparent:true,version:'1.1.1',opacity:.78,tiled:true,zIndex:242,attribution:'Radar data © NOAA/NWS'});
    siteRadarLayer.on('tileerror',()=>showToast('NWS radar image temporarily unavailable.'));
    map.removeLayer(radarLayer);setRadarFrame(radarFrames.length-1);if(radarEnabled)siteRadarLayer.addTo(map);
    $('#radarTitle').textContent=`${radarProducts[product].toUpperCase()} · ${currentRadarSite.properties.id}`;
  }catch(error){
    if(siteRadarLayer)map.removeLayer(siteRadarLayer);siteRadarLayer=null;radarFrames=mosaicRadarFrames;$('#radarTitle').textContent=`GLOBAL MOSAIC · ${siteId}`;$('#radarLive').textContent='MOSAIC';
    if(radarFrames.length){$('#radarSlider').max=String(radarFrames.length-1);setRadarFrame(radarFrames.length-1);if(radarEnabled)radarLayer.addTo(map);}
    showToast('No recent site scan; showing global radar mosaic.');
  }
}
function stationClass(p) { const c=String(p.fltcat||'').toLowerCase(); return ['vfr','mvfr','ifr','lifr'].includes(c)?c:'vfr'; }
function colorForStation(p) { return ({vfr:'#51a978',mvfr:'#4b98d6',ifr:'#df6464',lifr:'#9b70c8'})[stationClass(p)]; }
function tempText(value) { if(value===null||value===undefined||value==='') return '—'; const n=Number(value); return Number.isFinite(n)?`${Math.round(n)}°C`:'—'; }
function windText(p) { if(p.wdir==null||p.wspd==null) return '—'; const dir=p.wdir==='VRB'?'VRB':`${p.wdir}°`; return `${dir} at ${p.wspd} kt${p.wgst?` · gust ${p.wgst}`:''}`; }
function showToast(message) { const el=$('#toast');el.textContent=message;el.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show'),2400); }
function category(p) { return String(p.fltcat||'VFR').toUpperCase(); }
function stationPopup(p) {
  const site=escapeHTML(p.site||p.id||'Weather station'),code=escapeHTML(p.id||'');
  const wx=escapeHTML(p.wx||p.cover||'Conditions not reported');
  return `<div class="popup-title">${site}</div><div class="popup-sub">${code} · Weather station · ${escapeHTML(prettyTime(p.obsTime))}</div><div class="popup-reading"><span>${escapeHTML(tempText(p.temp))}<small>Temperature</small></span><span>${escapeHTML(tempText(p.dewp))}<small>Dew point</small></span><span>${escapeHTML(windText(p))}<small>Wind</small></span><span>${escapeHTML(p.visib==null?'—':`${p.visib} mi`)}<small>Visibility</small></span><span>${escapeHTML(category(p))}<small>Flight category</small></span><span>${wx}<small>Reported conditions</small></span></div>${p.rawOb?`<div class="popup-raw">${escapeHTML(p.rawOb)}</div>`:''}`;
}
function renderStations(data) {
  stationLayer.clearLayers();const latest=new Map();(data.features||[]).filter(f=>f.geometry?.coordinates?.length===2&&f.properties?.id).forEach(feature=>{const id=String(feature.properties.id).toUpperCase(),old=latest.get(id);if(!old||new Date(feature.properties.obsTime||0)>new Date(old.properties.obsTime||0))latest.set(id,feature);});stations=[...latest.values()];stationsLoadedAt=Date.now();
  stations.forEach(feature=>{const [lon,lat]=feature.geometry.coordinates,p=feature.properties;const marker=L.circleMarker([lat,lon],{renderer:stationRenderer,radius:5,color:'#fff',weight:1.5,fillColor:colorForStation(p),fillOpacity:1});marker.bindPopup(stationPopup(p),{maxWidth:280});marker.on('click',()=>{ setPanelOpen('alertsPanel',false); });feature._marker=marker;marker.addTo(stationLayer);});
  if(stationsEnabled)map.addLayer(stationLayer);
  updateMapCount();
}
function nwrPopup(p) {
  const counties=(p.counties||[]).slice(0,10).join(', ');
  const status=String(p.status||'UNKNOWN').replaceAll('_',' ');
  const statusClass=status==='NORMAL'?'nwr-normal':status==='DEGRADED'?'nwr-degraded':'nwr-out';
  return `<div class="popup-title">${escapeHTML(p.site||p.callsign)} NOAA Weather Radio</div><div class="popup-sub">${escapeHTML(p.callsign||'')} · ${escapeHTML(p.location||'Transmitter site')}</div><div class="popup-reading"><span>${escapeHTML(p.frequency||'—')} MHz<small>Broadcast frequency</small></span><span class="${statusClass}">${escapeHTML(status)}<small>Transmitter status</small></span><span>${escapeHTML(p.power||'—')} W<small>Power</small></span><span>${escapeHTML(p.wfo||'—')}<small>Forecast office</small></span></div>${counties?`<div class="popup-raw"><b>Served counties</b><br>${escapeHTML(counties)}${(p.counties||[]).length>10?'…':''}</div>`:''}<div class="popup-raw"><a href="https://www.weather.gov/nwr/sites?site=${encodeURIComponent(p.callsign||'')}" target="_blank" rel="noreferrer">NWS station details ↗</a></div>`;
}
function renderNwrStations(data) {
  nwrLayer.clearLayers();
  nwrStations=(data.features||[]).filter(f=>f.geometry?.coordinates?.length===2&&f.properties?.callsign);
  nwrStations.forEach(feature=>{
    const [lon,lat]=feature.geometry.coordinates,p=feature.properties;
    const marker=L.circleMarker([lat,lon],{radius:6,color:'#fff',weight:1.5,fillColor:'#e99a36',fillOpacity:1});
    marker.bindPopup(nwrPopup(p),{maxWidth:300});feature._marker=marker;marker.addTo(nwrLayer);
  });
  syncNwrLayer();
}
function syncNwrLayer() {
  const shouldShow=nwrEnabled&&map.getZoom()>=5;
  if(shouldShow&&!map.hasLayer(nwrLayer))map.addLayer(nwrLayer);
  if(!shouldShow&&map.hasLayer(nwrLayer))map.removeLayer(nwrLayer);
}
function alertFill(severity) { return ({Extreme:'#cf3d36',Severe:'#e06b42',Moderate:'#e39b3f',Minor:'#4f84d5'})[severity]||'#8793a0'; }
function styleAlert(feature) { const p=feature.properties||{};return {color:alertFill(p.severity),weight:p.severity==='Extreme'?2.8:2.1,opacity:.95,fillColor:alertFill(p.severity),fillOpacity:p.severity==='Extreme'?.24:.17}; }
function styleOutage(feature){const p=feature.properties||{},band=Number(p.band),colors=['#fae58e','#ffc15e','#ff914c','#ef6548','#da3e55','#aa2f61'];const color=colors[Math.max(0,Math.min(5,Number.isFinite(band)?band:0))];return{color,weight:.8,opacity:.75,fillColor:color,fillOpacity:.18+Math.max(0,Math.min(5,Number.isFinite(band)?band:0))*.055};}
function bindOutage(feature,layer){const p=feature.properties||{},customers=Number(p.customersOut)||0,pct=Number(p.pctOut);layer.bindTooltip(`<b>${escapeHTML(p.fips||'County')}</b><br>${customers.toLocaleString()} customers out${Number.isFinite(pct)?` · ${pct.toFixed(1)}%`:''}`,{sticky:true});layer.on('click',()=>L.popup().setLatLng(layer.getBounds().getCenter()).setContent(`<div class="outage-popup"><b>Power outages</b><span>${customers.toLocaleString()} customers reported out</span>${Number.isFinite(pct)?`<span>${pct.toFixed(1)}% of tracked customers</span>`:''}<small>County level · MassOutage</small></div>`).openOn(map));}
function pointInRing(point,ring){let inside=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const [xi,yi]=ring[i],[xj,yj]=ring[j];if(((yi>point[1])!==(yj>point[1]))&&(point[0]<(xj-xi)*(point[1]-yi)/(yj-yi||1e-12)+xi))inside=!inside;}return inside;}
function alertContains(feature,latlng){const geometry=feature.geometry;if(!geometry)return false;const point=[latlng.lng,latlng.lat],polygons=geometry.type==='Polygon'?[geometry.coordinates]:geometry.type==='MultiPolygon'?geometry.coordinates:[];return polygons.some(polygon=>polygon.length&&pointInRing(point,polygon[0])&&!polygon.slice(1).some(hole=>pointInRing(point,hole)));}
function alertReportHtml(feature){const p=feature.properties||{},headline=p.headline||p.event||'NWS alert',source=p['@id']||p.id;let href='https://api.weather.gov/alerts';try{const parsed=new URL(source,href);if(parsed.hostname==='api.weather.gov'&&parsed.pathname.startsWith('/alerts'))href=parsed.href;}catch{}return `<article class="alert-report"><span class="alert-report-kicker">NATIONAL WEATHER SERVICE · ${escapeHTML(p.senderName||p.sender||'OFFICIAL ALERT')}</span><h3>${escapeHTML(headline)}</h3><div class="alert-report-area">${escapeHTML(p.areaDesc||'United States')}</div><div class="alert-report-facts"><span><b>${escapeHTML(p.severity||'Unknown')}</b><small>Severity</small></span><span><b>${escapeHTML(p.urgency||'Unknown')}</b><small>Urgency</small></span><span><b>${escapeHTML(p.certainty||'Unknown')}</b><small>Certainty</small></span></div><div class="alert-report-times"><span>Effective ${escapeHTML(prettyTime(p.effective||p.onset))}</span><span>Expires ${escapeHTML(prettyTime(p.expires||p.ends))}</span></div>${p.description?`<p>${escapeHTML(p.description)}</p>`:''}${p.instruction?`<details><summary>Instructions</summary><p>${escapeHTML(p.instruction)}</p></details>`:''}<a class="alert-report-source" href="${escapeHTML(href)}" target="_blank" rel="noreferrer">Open official NWS alert ↗</a></article>`;}
function renderAlertPopup(){if(!activeAlertPopup)return;const list=alertPopupFeatures;if(!list.length)return;const nav=popupMode==='single'&&list.length>1?`<div class="alert-popup-nav"><button type="button" data-alert-prev aria-label="Previous alert">‹</button><span>${alertPopupIndex+1} of ${list.length}</span><button type="button" data-alert-next aria-label="Next alert">›</button></div>`:'';const body=popupMode==='list'?list.map(alertReportHtml).join(''):alertReportHtml(list[alertPopupIndex]);activeAlertPopup.setContent(`<div class="popup-drag-handle ${popupDragEnabled?'':'hidden'}" aria-label="Drag popup">⠿ Drag to move</div>${nav}<div class="alert-report-list ${popupMode==='list'?'list-mode':'single-mode'}">${body}</div>`);const root=activeAlertPopup.getElement();root?.querySelector('[data-alert-prev]')?.addEventListener('click',e=>{e.stopPropagation();alertPopupIndex=(alertPopupIndex+list.length-1)%list.length;renderAlertPopup();});root?.querySelector('[data-alert-next]')?.addEventListener('click',e=>{e.stopPropagation();alertPopupIndex=(alertPopupIndex+1)%list.length;renderAlertPopup();});if(popupDragEnabled&&root)enablePopupDrag({popup:activeAlertPopup});}
function showAlertPopup(features,latlng,selectedId){if(!features.length)return;alertPopupFeatures=features;const selectedIndex=features.findIndex(f=>f.properties?.id===selectedId);alertPopupIndex=Math.max(0,selectedIndex);activeAlertPopup=L.popup({maxWidth:370,maxHeight:390,className:'alert-report-popup',autoPanPaddingTopLeft:[65,100],autoPanPaddingBottomRight:[45,100]}).setLatLng(latlng).setContent('');activeAlertPopup.openOn(map);renderAlertPopup();setPanelOpen('alertsPanel',false);}
function bindAlert(feature,layer){layer.options.bubblingMouseEvents=false;layer.on('click',event=>{const matches=alerts.filter(item=>alertContains(item,event.latlng));if(!matches.some(item=>item.properties?.id===feature.properties?.id))matches.unshift(feature);showAlertPopup(matches,event.latlng,feature.properties?.id);});}
function normalizedAlerts(data) { const now=Date.now();return (data.features||[]).filter(f=>{const p=f.properties||{};return p.status==='Actual'&&(!p.expires||new Date(p.expires).getTime()>now)}).sort((a,b)=>{const pa=a.properties||{},pb=b.properties||{};return (severityOrder[pa.severity]??4)-(severityOrder[pb.severity]??4)||new Date(pa.expires||0)-new Date(pb.expires||0)}); }
function renderAlerts() {
  const box=$('#alertResults');box.replaceChildren();const list=alerts.slice(0,120);
  if(!list.length){box.innerHTML='<div class="loading">No active NWS alerts right now.</div>';return;}
  list.forEach(feature=>{const p=feature.properties||{};const row=document.createElement('button');row.className='alert-row';row.dataset.alert=p.id||'';const type=String(p.event||'alert').toLowerCase();const icon=document.createElement('span');icon.className=`alert-severity ${type.includes('warning')?'warning':type.includes('watch')?'watch':'advisory'}`;icon.textContent=type.includes('warning')?'!':type.includes('watch')?'◷':'i';const content=document.createElement('span');content.className='row-content';const title=document.createElement('b');title.textContent=p.event||'Weather alert';const area=document.createElement('small');area.textContent=p.areaDesc||'United States';const meta=document.createElement('span');meta.className='row-meta';meta.textContent=`${p.severity||'Alert'} · expires ${prettyTime(p.expires)}`;content.append(title,area,meta);const arrow=document.createElement('span');arrow.className='arrow';arrow.textContent='›';row.append(icon,content,arrow);row.addEventListener('click',()=>selectAlert(p.id));box.append(row);});
  if(alerts.length>list.length){const more=document.createElement('div');more.className='loading';more.textContent=`Showing ${list.length} of ${alerts.length} current alerts.`;box.append(more);}
}
function stormProbability(feature,key='probsevere'){const p=feature.properties||{},direct={probsevere:'ProbSevere',probtor:'ProbTor',probhail:'ProbHail',probwind:'ProbWind'}[key];return Number(p[direct]??p.models?.[key]?.PROB??p.models?.[key]?.probability??p[`${key.toUpperCase()}_PROB`]??NaN);}
function styleStormCell(feature){const p=stormProbability(feature),color=p>=60?'#ed4b42':p>=30?'#ed9940':'#f2c64f';return{color,weight:2.8,opacity:1,fillColor:color,fillOpacity:.3,interactive:true,className:'storm-cell-area'};}
function stormCellCenter(feature){const geometry=feature.geometry;if(!geometry)return null;const polygons=geometry.type==='Polygon'?[geometry.coordinates]:geometry.type==='MultiPolygon'?geometry.coordinates:[];const ring=polygons[0]?.[0]||[];if(!ring.length)return null;const points=ring.slice(0,-1);if(!points.length)return null;const [lon,lat]=points.reduce((sum,point)=>[sum[0]+point[0],sum[1]+point[1]],[0,0]).map(value=>value/points.length);return Number.isFinite(lat)&&Number.isFinite(lon)?[lat,lon]:null;}
function parseStormTime(value){if(!value)return NaN;const match=String(value).match(/(\d{4})(\d{2})(\d{2})[_T](\d{2})(\d{2})(\d{2})/);return match?Date.UTC(+match[1],+match[2]-1,+match[3],+match[4],+match[5],+match[6]):Date.parse(value);}
function stormBearing(a,b){const [lon1,lat1]=a.map(v=>v*Math.PI/180),[lon2,lat2]=b.map(v=>v*Math.PI/180),dLon=lon2-lon1,y=Math.sin(dLon)*Math.cos(lat2),x=Math.cos(lat1)*Math.sin(lat2)-Math.sin(lat1)*Math.cos(lat2)*Math.cos(dLon);return(Math.atan2(y,x)*180/Math.PI+360)%360;}
function stormDirection(bearing){return['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'][Math.round(bearing/22.5)%16];}
function stormMovement(feature){const id=String(feature.properties?.ID??feature.properties?.Id??feature.properties?.id??''),track=stormData?.tracks?.features?.find(item=>String(item.properties?.id)===id),coords=track?.geometry?.coordinates||[],observations=Number(track?.properties?.observations)||coords.length;if(coords.length<2)return null;const start=coords[0],end=coords.at(-1),startTime=parseStormTime(track.properties?.firstSeen),endTime=parseStormTime(track.properties?.lastSeen),hours=(endTime-startTime)/3600000;if(!Number.isFinite(hours)||hours<=0)return null;const R=3958.7613,lat1=start[1]*Math.PI/180,lat2=end[1]*Math.PI/180,dLat=lat2-lat1,dLon=(end[0]-start[0])*Math.PI/180,a=Math.sin(dLat/2)**2+Math.cos(lat1)*Math.cos(lat2)*Math.sin(dLon/2)**2,miles=2*R*Math.atan2(Math.sqrt(a),Math.sqrt(1-a)),bearing=stormBearing(start,end);if(miles<.02)return{speed:0,bearing,direction:'Stationary',observations,minutes:Math.round(hours*60)};return{speed:miles/hours,bearing,direction:stormDirection(bearing),observations,minutes:Math.max(1,Math.round(hours*60))};}
function openStormCellDetails(feature,latlng){const p=feature.properties||{},id=p.ID??p.Id??p.id??'—',severe=stormProbability(feature),tornado=stormProbability(feature,'probtor'),hail=stormProbability(feature,'probhail'),wind=stormProbability(feature,'probwind'),reflectivity=Number(p.COMPREF??NaN),echoTop=Number(p.EchoTop_50??NaN),flash=Number(p.FLASH_RATE??p.flash_rate??NaN),mesh=Number(p.MESH??p.mesh??NaN),movement=stormMovement(feature);const facts=[['ProbSevere',severe,'%'],['Tornado',tornado,'%'],['Hail',hail,'%'],['Wind',wind,'%'],['Composite refl.',reflectivity,' dBZ'],['Echo top',echoTop,' km']].filter(([,value])=>Number.isFinite(value)).map(([name,value,unit])=>`<span><b>${unit==='%'?Math.round(value):value.toFixed(1)}${unit}</b><small>${name}</small></span>`).join('');const motion=movement?`<div class="storm-motion"><span class="storm-motion-arrow" style="--motion-bearing:${movement.bearing}deg" aria-hidden="true">↑</span><span><b>${movement.direction} · ${Math.round(movement.speed)} mph</b><small>${movement.observations} scans · tracked ${movement.minutes} min</small></span></div>`:'<div class="storm-motion unavailable"><span class="storm-motion-arrow" aria-hidden="true">·</span><span><b>Movement developing</b><small>More scans needed to estimate speed</small></span></div>';L.popup({maxWidth:340,autoPan:true,closeButton:true,className:'storm-cell-popup'}).setLatLng(latlng).setContent(`<div class="storm-popup"><b>Tracked storm cell ${escapeHTML(id)}</b>${facts?`<div class="storm-facts">${facts}</div>`:'<p>Storm measurements are not available for this cell.</p>'}${motion}<p>${Number.isFinite(flash)&&flash>0?`Lightning flash rate · ${flash.toFixed(1)} per minute<br>`:''}${Number.isFinite(mesh)&&mesh>0?`Estimated hail size · ${(mesh/25.4).toFixed(2)} in`:''}</p><small>NOAA MRMS ProbSevere · updated about every 2 minutes</small></div>`).openOn(map);}
function bindStormCell(feature,layer){const p=feature.properties||{},id=p.ID??p.Id??p.id??'—',severe=stormProbability(feature);layer.options.interactive=true;layer.bindTooltip(`Click storm cell ${escapeHTML(id)} · ${Number.isFinite(severe)?`ProbSevere ${severe}%`:'view details'}`,{sticky:true});layer.on('click',event=>openStormCellDetails(feature,event.latlng));}
function renderStormCellHitTargets(features){stormCellHitLayer.clearLayers();for(const feature of features){const center=stormCellCenter(feature);if(!center)continue;const probability=stormProbability(feature),color=probability>=60?'#ed4b42':probability>=30?'#ed9940':'#f2c64f',id=feature.properties?.ID??feature.properties?.Id??feature.properties?.id??'—',movement=stormMovement(feature),arrow=movement?`<span class="storm-cell-motion-arrow" style="--motion-bearing:${movement.bearing}deg" aria-hidden="true">↑</span>`:'';const icon=L.divIcon({className:'storm-cell-hit-marker',html:`${arrow}<span class="storm-cell-dot" style="--cell-color:${color}" aria-hidden="true"></span>`,iconSize:[32,32],iconAnchor:[16,16],tooltipAnchor:[0,-16],ariaLabel:`Open storm cell ${id} details`});const target=L.marker(center,{icon,keyboard:true,title:`Open storm cell ${id} details`,riseOnHover:true,zIndexOffset:120,bubblingMouseEvents:false});target.bindTooltip(`Cell ${escapeHTML(id)}${movement?` · ${movement.direction} ${Math.round(movement.speed)} mph`:''} · click for details`,{direction:'top',sticky:true});target.on('click',event=>openStormCellDetails(feature,event.latlng));target.addTo(stormCellHitLayer);}}
function renderLightning(){lightningLayer.clearLayers();for(const feature of stormData?.features||[]){const p=feature.properties||{},flash=Number(p.FLASH_RATE??p.flash_rate??0);if(!Number.isFinite(flash)||flash<=0||!feature.geometry)continue;const rings=feature.geometry.type==='Polygon'?[feature.geometry.coordinates]:feature.geometry.type==='MultiPolygon'?feature.geometry.coordinates:[];const ring=rings[0]?.[0]||[];if(!ring.length)continue;const center=ring.slice(0,-1).reduce((sum,point)=>[sum[0]+point[0],sum[1]+point[1]],[0,0]).map(value=>value/(ring.length-1));const marker=L.circleMarker([center[1],center[0]],{radius:Math.min(18,7+flash*.35),color:'#fff',weight:2,fillColor:'#e9c2ff',fillOpacity:.9});marker.bindTooltip(`Lightning activity · ${flash.toFixed(1)} flashes/min`);marker.addTo(lightningLayer);}}
async function loadStormData(){try{const data=await getJSON('/api/storms');stormData=data;stormCellLayer.clearLayers();const features=data.features||[];stormCellLayer.addData({type:'FeatureCollection',features});renderStormCellHitTargets(features);stormTrackLayer.clearLayers();stormTrackLayer.addData(data.tracks||{type:'FeatureCollection',features:[]});renderLightning();if(stormCellsEnabled){if(!map.hasLayer(stormCellLayer))stormCellLayer.addTo(map);stormCellHitLayer.addTo(map);}if(stormTracksEnabled&&!map.hasLayer(stormTrackLayer))stormTrackLayer.addTo(map);if(lightningEnabled&&!map.hasLayer(lightningLayer))lightningLayer.addTo(map);}catch{showToast('NOAA storm-cell data is temporarily unavailable.');}}
function syncStormRefresh(){clearInterval(stormRefreshTimer);if(stormCellsEnabled||stormTracksEnabled||lightningEnabled)stormRefreshTimer=setInterval(loadStormData,120000);}
async function loadOutageData(){try{const data=await getJSON('/api/outages');outageData=data;outageLayer.clearLayers();outageLayer.addData({type:'FeatureCollection',features:data.features||[]});if(outagesEnabled&&!map.hasLayer(outageLayer))outageLayer.addTo(map);}catch{showToast('Power outage data is temporarily unavailable.');}}
function syncOutageRefresh(){clearInterval(outageRefreshTimer);if(outagesEnabled)outageRefreshTimer=setInterval(loadOutageData,300000);}
function updateTornadoLayer(){tornadoLayer.clearLayers();tornadoLayer.addData({type:'FeatureCollection',features:alerts.filter(f=>/tornado warning|tornado emergency/i.test(f.properties?.event||'' )&&f.geometry)});if(tornadoesEnabled&&!map.hasLayer(tornadoLayer))tornadoLayer.addTo(map);}
function updateTowerRange(){towerRangeLayer.clearLayers();if(!rangeRingsEnabled||!currentRadarSite)return;const [lon,lat]=currentRadarSite.geometry.coordinates;[25,50,100].forEach((miles,index)=>L.circle([lat,lon],{radius:miles*1609.344,color:'#ffd45a',weight:index===2?1.5:1,opacity:.74,fill:false,dashArray:index?'5 6':'',interactive:false}).addTo(towerRangeLayer));if(!map.hasLayer(towerRangeLayer))towerRangeLayer.addTo(map);}
function setModelView(on){modelEnabled=!!on;$('#modelsTab').classList.toggle('active',modelEnabled);$('#mapTab').classList.toggle('active',!modelEnabled);$('#modelsPanel').classList.toggle('hidden',!modelEnabled);if(modelEnabled){setPanelOpen('alertsPanel',false);$('#layersPanel').classList.add('hidden');if(!map.hasLayer(modelGridLayer))modelGridLayer.addTo(map);scheduleModelGrid(80);}else{map.removeLayer(modelGridLayer);if(modelRequest)modelRequest.abort();}}
function scheduleModelGrid(delay=450){clearTimeout(modelRefreshTimer);if(modelEnabled)modelRefreshTimer=setTimeout(loadModelGrid,delay);}
const conusModelPolygon=[[-124.8,48.5],[-123,42],[-117,33],[-114,32.5],[-111,31.3],[-109,31.3],[-106,31.8],[-103,29.5],[-100,29],[-97,25.8],[-93.5,29],[-90,29],[-89,30.2],[-85,30.2],[-82,24.5],[-80.5,25],[-80,29],[-81,31],[-80,33],[-78.5,34.5],[-75.5,35],[-75,38],[-73,40],[-69.5,43],[-67,45.2],[-69,47.5],[-72,45],[-75,45],[-79,43],[-82,41],[-84.5,46],[-88,47],[-90,46],[-94,49],[-100,49],[-110,49],[-117,49],[-124.8,48.5]];
function insideConusModel(lat,lon){let inside=false;for(let i=0,j=conusModelPolygon.length-1;i<conusModelPolygon.length;j=i++){const [xi,yi]=conusModelPolygon[i],[xj,yj]=conusModelPolygon[j],cross=((yi>lat)!==(yj>lat))&&(lon<(xj-xi)*(lat-yi)/(yj-yi)+xi);if(cross)inside=!inside;}return inside;}
function modelCoordinates(){
  const bounds=map.getBounds(),points=[];
  if(modelCode==='hrrr'){
    // Keep the sample lattice anchored to the HRRR domain. Sampling an even
    // grid from the current viewport can leave the US polygon empty at common
    // zoom levels, even when the map is centered over the country.
    // Thin the anchored lattice (every 1st, 2nd, 3rd... node) until it fits the 64-point request cap,
    // so zoomed-out views stay evenly covered instead of losing the northern states.
    for(const k of [1,2,3,4]){
      points.length=0;
      for(let row=0;row<=12;row+=k)for(let col=0;col<=18;col+=k){
        const lat=25+row*2,lon=-125+col*3.25;
        if(insideConusModel(lat,lon)&&bounds.contains([lat,lon]))points.push([lat,Number(lon.toFixed(2))]);
      }
      if(points.length<=64)break;
    }
  }else{
    const west=Math.max(-180,bounds.getWest()),east=Math.min(180,bounds.getEast()),south=Math.max(-80,bounds.getSouth()),north=Math.min(80,bounds.getNorth());
    if(east<=west||north<=south)return[];
    // Sample on a fixed lat/lon lattice (step chosen from the view size) so nearby pans reuse cached requests.
    const spanLat=north-south,spanLon=east-west;
    const step=[.25,.5,1,2,3,5,10,15,20,30,45].find(s=>(Math.floor(spanLat/s)+1)*(Math.floor(spanLon/s)+1)<=64)||45;
    for(let lat=Math.ceil(south/step)*step;lat<=north;lat+=step)for(let lon=Math.ceil(west/step)*step;lon<=east;lon+=step)points.push([Number(lat.toFixed(3)),Number(lon.toFixed(3))]);
    if(!points.length)points.push([Number(((south+north)/2).toFixed(3)),Number(((west+east)/2).toFixed(3))]);
  }
  return points.slice(0,64);
}
async function loadModelGrid(){if(!modelEnabled)return;if(modelVariable==='composite'){if(modelRequest)modelRequest.abort();modelData=null;modelGridLayer.clearLayers();if(mosaicRadarFrames.length){if(compositeFrameIndex<0)compositeFrameIndex=mosaicRadarFrames.length-1;syncCompositeTimeline();applyCompositeFrame();}else{$('#modelStatus').textContent='Loading recent radar frames…';loadRadar();}return;}const points=modelCoordinates();if(!points.length){if(modelCode==='hrrr'&&map.getZoom()<5.2){$('#modelStatus').textContent='Centering the map on the HRRR coverage area…';map.flyTo([39,-98],5.2,{duration:.55});scheduleModelGrid(750);return;}$('#modelStatus').textContent=modelCode==='hrrr'?'HRRR guidance covers the contiguous United States. Pan the map over the U.S. or choose ECMWF.':'No forecast points in this view. Pan the map or zoom out.';return;}if(modelRequest)modelRequest.abort();modelRequest=new AbortController();const request=modelRequest;$('#modelStatus').textContent=`Loading ${modelCode==='hrrr'?'HRRR':'ECMWF IFS'} guidance…`;const packed=points.map(p=>p.join(',')).join(';');try{const response=await fetch(`/api/model-grid?model=${modelCode}&points=${encodeURIComponent(packed)}`,{signal:request.signal,headers:{Accept:'application/json'}});const data=await response.json();if(!response.ok)throw new Error(data.detail||data.error||`Forecast service returned ${response.status}`);if(!modelEnabled||request!==modelRequest)return;modelData=data;drawModelGrid();}catch(error){if(error.name!=='AbortError'&&request===modelRequest){const detail=error.message==='Failed to fetch'?'Forecast service is unreachable right now. Check your connection and try again.':error.message||'Forecast data is temporarily unavailable.';$('#modelStatus').textContent=detail;}}}
function syncCompositeTimeline(){const slider=$('#modelHour');if(!mosaicRadarFrames.length)return;slider.min='0';slider.max=String(mosaicRadarFrames.length-1);slider.value=String(Math.max(0,Math.min(mosaicRadarFrames.length-1,compositeFrameIndex)));const oldest=mosaicRadarFrames[0]?.time,newest=mosaicRadarFrames.at(-1)?.time,hours=oldest&&newest?Math.max(1,Math.round((newest-oldest)/3600)):1;$('#modelHourTitle').firstChild.textContent=`PAST RADAR · ${hours}H`;}
function applyCompositeFrame(){if(!modelEnabled||modelVariable!=='composite'||!mosaicRadarFrames.length)return;compositeFrameIndex=Math.max(0,Math.min(mosaicRadarFrames.length-1,compositeFrameIndex));const frame=mosaicRadarFrames[compositeFrameIndex];radarLayer.setUrl(radarFrameUrl(frame));radarLayer.addTo(map);$('#modelHour').value=String(compositeFrameIndex);$('#modelHourLabel').textContent=radarFrameLabel(frame);$('#modelStatus').textContent=`Composite reflectivity · ${radarFrameLabel(frame)} · observed radar`;
}
function num(value){return value==null?NaN:Number(value);}
function windChillF(tempF,mph){if(tempF>50||mph<3)return tempF;return 35.74+.6215*tempF-35.75*Math.pow(mph,.16)+.4275*tempF*Math.pow(mph,.16);}
function barbSvg(speedMph){let knots=speedMph*.868976,remaining=Math.round(knots/5)*5,parts='',y=7;if(remaining>=50){parts+='<path d="M16 7 L29 12 L16 17 Z" fill="#10243b"/>';remaining-=50;y=18;}while(remaining>=10){parts+=`<path d="M16 ${y} L28 ${y+6}"/>`;y+=6;remaining-=10;}if(remaining>=5)parts+=`<path d="M16 ${y} L23 ${y+3}"/>`;return `<svg viewBox="0 0 32 34" aria-hidden="true"><g fill="none" stroke="#10243b" stroke-width="2.3" stroke-linecap="round"><path d="M16 30 L16 6"/>${parts}</g></svg>`;}
function modelReading(location){const h=location.hourly||{},i=modelHour,at=(name)=>num(h[name]?.[i]);const temp=at('temperature_2m'),wind=at('wind_speed_10m'),direction=at('wind_direction_10m'),gust=at('wind_gusts_10m'),visibility=at('visibility');let value,unit,title;switch(modelVariable){case'gust':value=gust;unit='mph';title='Wind gust';break;case'temperature':value=temp;unit='°F';title='Temperature';break;case'windchill':value=Number.isFinite(temp)&&Number.isFinite(wind)?windChillF(temp,wind):NaN;unit='°F';title='Wind chill';break;case'visibility':value=Number.isFinite(visibility)?visibility/1609.344:NaN;unit='mi';title='Visibility';break;default:value=wind;unit='mph';title='Wind';}return{value,unit,title,wind,direction,gust,temp,visibility,time:h.time?.[i]||''};}
function modelColor(variable,value){if(variable==='temperature'||variable==='windchill'){if(value<20)return'#4687e8';if(value<40)return'#40b9d1';if(value<60)return'#43b883';if(value<80)return'#e6c846';if(value<95)return'#f28c3b';return'#dc4d49';}if(variable==='visibility'){if(value<1)return'#d9474c';if(value<3)return'#e68b43';if(value<5)return'#e5c747';return'#42ae88';}if(value<15)return'#59b7d8';if(value<30)return'#4db882';if(value<50)return'#e4c747';if(value<70)return'#ee923c';return'#d64a4a';}
function drawModelGrid(){modelGridLayer.clearLayers();if(!modelData?.locations)return;let rendered=0,validTime='';modelData.locations.forEach(location=>{const h=location.hourly||{},r=modelReading({...location,hourly:{...h,time:h.time}});const nearest=h.time?.findIndex(t=>Date.parse(`${t}:00Z`)>=Date.now()-30*60*1000)??0;const i=(nearest<0?0:nearest)+modelHour;const valueAt=(name)=>num(h[name]?.[i]);r.temp=valueAt('temperature_2m');r.wind=valueAt('wind_speed_10m');r.direction=valueAt('wind_direction_10m');r.gust=valueAt('wind_gusts_10m');r.visibility=valueAt('visibility')/1609.344;r.time=h.time?.[i]||'';switch(modelVariable){case'gust':r.value=r.gust;r.unit='mph';r.title='Wind gust';break;case'temperature':r.value=r.temp;r.unit='°F';r.title='Temperature';break;case'windchill':r.value=Number.isFinite(r.temp)&&Number.isFinite(r.wind)?windChillF(r.temp,r.wind):NaN;r.unit='°F';r.title='Wind chill';break;case'visibility':r.unit='mi';r.value=r.visibility;r.title='Visibility';break;default:r.value=r.wind;r.unit='mph';r.title='Wind';}if(!Number.isFinite(r.value)||!Number.isFinite(location.latitude)||!Number.isFinite(location.longitude))return;validTime=r.time||validTime;const latlng=[location.latitude,location.longitude],windMode=modelVariable==='wind'&&windBarbsEnabled;let html;if(windMode){const rotation=Number.isFinite(r.direction)?r.direction:0;html=`<span class="model-wind-marker"><i style="transform:rotate(${rotation}deg)">${barbSvg(r.wind||0)}</i><b>${Math.round(r.wind)}<small>mph</small></b></span>`;}else{const text=modelVariable==='visibility'?`${r.value.toFixed(1)} mi`:`${Math.round(r.value)} ${r.unit}`;html=`<span class="model-value-marker" style="--model-color:${modelColor(modelVariable,r.value)}">${escapeHTML(text)}</span>`;}const marker=L.marker(latlng,{icon:L.divIcon({className:'model-map-icon',html,iconSize:windMode?[50,46]:[58,24],iconAnchor:windMode?[25,23]:[29,12]}),keyboard:false,title:`${r.title}: ${r.value.toFixed(1)} ${r.unit}`});marker.bindTooltip(`${escapeHTML(r.title)} · ${r.value.toFixed(1)} ${escapeHTML(r.unit)}${Number.isFinite(r.gust)?` · Gust ${Math.round(r.gust)} mph`:''}`,{direction:'top',opacity:.95});marker.addTo(modelGridLayer);rendered++;});const time=validTime?clockTime(new Date(`${validTime}:00Z`)):'—';$('#modelHourLabel').textContent=`+${modelHour}h`;$('#modelStatus').textContent=rendered?`${modelCode==='hrrr'?'HRRR · CONUS':'ECMWF IFS · Global'} · ${rendered} points · valid ${time}`:'No values in this view. Try a different forecast hour or model.';}
function updateModelControls(){const next=$('#modelSelect').value,changed=next!==modelCode,wasComposite=modelVariable==='composite';modelCode=next;modelVariable=$('#modelVariable').value;windBarbsEnabled=$('#windBarbsToggle').checked;if(modelVariable==='composite'){if(!wasComposite)compositeFrameIndex=mosaicRadarFrames.length-1;$('#modelHourTitle').firstChild.textContent='PAST RADAR';if(mosaicRadarFrames.length){syncCompositeTimeline();applyCompositeFrame();}else $('#modelHourLabel').textContent='Loading…';}else{$('#modelHourTitle').firstChild.textContent='FORECAST HOUR';const slider=$('#modelHour');slider.min='0';slider.max='48';slider.value=String(modelHour);$('#modelHourLabel').textContent=`+${modelHour}h`;}if(changed){modelData=null;modelGridLayer.clearLayers();}else if(modelData&&modelVariable!=='composite')drawModelGrid();if(modelEnabled)scheduleModelGrid(100);}
function setLayerButton(button,on){button.classList.toggle('on',on);}
function setMapStyle(name,persist=true){if(!baseMaps[name])return;map.removeLayer(baseMaps[activeBaseMap]);activeBaseMap=name;baseMaps[name].addTo(map);const pane=map.getPane('baseMapPane');pane.classList.remove('base-style-streets','base-style-light','base-style-dark');pane.classList.add(`base-style-${name}`);$$('[data-map-style]').forEach(button=>button.classList.toggle('on',button.dataset.mapStyle===name));$('#tileAttribution').textContent=name==='streets'?'Map © OpenStreetMap':'Map © Esri';if(persist)try{localStorage.setItem('tempest-map-style',name);}catch{}}
function showMyLocation(){if(!navigator.geolocation){showToast(window.isSecureContext?'Location is not available in this browser.':'Open Tempest on localhost or HTTPS to use your location.');return;}const button=$('#locateBtn');button.classList.add('locating');let retried=false;const finish=()=>button.classList.remove('locating');const found=position=>{const {latitude,longitude,accuracy}=position.coords;if(!Number.isFinite(latitude)||!Number.isFinite(longitude)){finish();showToast('Your device returned an invalid location.');return;}if(userLocationLayer)map.removeLayer(userLocationLayer);userLocationLayer=L.layerGroup([L.circle([latitude,longitude],{radius:Math.max(30,accuracy||80),color:'#3482ee',weight:1,fillColor:'#3482ee',fillOpacity:.12,interactive:false}),L.circleMarker([latitude,longitude],{radius:7,color:'#fff',weight:3,fillColor:'#347ee7',fillOpacity:1,interactive:false})]).addTo(map);map.flyTo([latitude,longitude],Math.max(7,map.getZoom()),{duration:.65});finish();showToast(accuracy>5000?`Showing approximate location · ±${(accuracy/1000).toFixed(0)} km`:'Showing your location.');};const failed=error=>{if(error.code===3&&!retried){retried=true;navigator.geolocation.getCurrentPosition(found,failed,{enableHighAccuracy:false,timeout:45000,maximumAge:300000});return;}finish();showToast(error.code===1?'Allow location access for Tempest in your browser settings, then try again.':error.code===2?'Your device could not determine a location. Check location services and try again.':'Location timed out. Localhost supports location; check this browser’s site permission and your device location services.');};navigator.geolocation.getCurrentPosition(found,failed,{enableHighAccuracy:false,timeout:30000,maximumAge:300000});}
function setProbeVisible(visible){$('#probeSetting').checked=visible;$('#probeToggle').classList.toggle('on',visible);$('#probeToggle').setAttribute('aria-pressed',String(visible));try{localStorage.setItem('tempest-probe',String(visible));}catch{}map.getContainer().classList.toggle('map-probing',visible);if(!visible){$('#radarProbe').classList.add('hidden');if(probeRequest)probeRequest.abort();lastProbeKey='';}else if(pickerMode==='center')sampleMapCenter();}
function setPickerMode(mode){pickerMode=mode==='mouse'?'mouse':'center';$$('[data-picker-mode]').forEach(button=>button.classList.toggle('selected',button.dataset.pickerMode===pickerMode));try{localStorage.setItem('tempest-picker-mode',pickerMode);}catch{}lastProbeKey='';if($('#probeSetting').checked&&pickerMode==='center')sampleMapCenter();else $('#radarProbe').classList.add('hidden');}
function sampleMapCenter(){if(!$('#probeSetting').checked||pickerMode!=='center')return;const size=map.getSize(),point=L.point(size.x/2,size.y/2);requestRadarSample(map.containerPointToLatLng(point),point);}
function updateRadarScale(){const product=$('#radarProductSelect').value,wind=$('#windUnits').value;let low='−10 dBZ',high='75 dBZ',gradient='linear-gradient(90deg,#5b4bdb,#167bfa,#00b9f2,#08b875,#d7db31,#ff9a21,#ed3e32,#ad236e)';if(product==='sr_bvel'){const max=wind==='kt'?64:wind==='kmh'?119:74,unit=wind==='kt'?'kt':wind==='kmh'?'km/h':'mph';low=`−${max} ${unit}`;high=`+${max} ${unit}`;gradient='linear-gradient(90deg,#3138b9,#2475e4,#46bde2,#c2c8cd,#7fd66c,#e9d84e,#ee8432,#c32c38)';}else if(product==='bdhc'){low='Snow';high='Rain';gradient='linear-gradient(90deg,#7354dc,#62b9e7,#60b778,#f0cf4f,#e88737)';}else if(product==='boha'||product==='bdsa'){low=`0 ${$('#precipUnits').value}`;high=`4+ ${$('#precipUnits').value}`;gradient='linear-gradient(90deg,#e6edf3,#80d56f,#f0df42,#f28b36,#d83239,#a52ca6)';}$('#scaleLow').textContent=low;$('#scaleHigh').textContent=high;$('#scaleGradient').style.background=gradient;$('#radarScale').setAttribute('aria-label',`${radarProducts[product]||'Radar'} color scale`);}
function scaleValueAt(percent){const product=$('#radarProductSelect').value;if(product==='sr_bref')return `${(-10+85*percent).toFixed(1)} dBZ`;if(product==='sr_bvel'){const unit=$('#windUnits').value,limit=unit==='kt'?64:unit==='kmh'?119:74;return `${Math.round((percent*2-1)*limit)} ${unit==='kt'?'kt':unit==='kmh'?'km/h':'mph'}`;}if(product==='bdhc')return percent<.35?'Snow':percent<.65?'Mixed':'Rain';const unit=$('#precipUnits').value;return `${(4*percent).toFixed(1)} ${unit}`;}
function showScaleReadout(event){const bar=$('#scaleGradient').getBoundingClientRect(),ratio=Math.max(0,Math.min(1,(event.clientX-bar.left)/bar.width)),bubble=$('#scaleReadout'),marker=$('#scaleIndicator');bubble.textContent=scaleValueAt(ratio);bubble.style.left=`${ratio*100}%`;marker.style.left=`${ratio*100}%`;bubble.classList.add('visible');marker.classList.add('visible');}
function describeRadarSample(sample,product){
  if(!sample)return {title:'No sample at this point',value:'Try a colored radar return.'};
  const rgba=[sample.red_band||0,sample.green_band||0,sample.blue_band||0,sample.alpha_band??255];
  if(rgba[3]===0)return {title:'No radar echo',value:'No return at this point in this scan.'};
  const [r,g,b]=rgba,max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;
  if(product==='sr_bref'){
    const palette=[[0,236,236,5],[1,160,246,10],[0,0,246,15],[0,255,0,20],[0,200,0,25],[0,144,0,30],[255,255,0,35],[231,192,0,40],[255,144,0,45],[255,0,0,50],[214,0,0,55],[192,0,0,60],[255,0,255,65],[153,85,201,70]];
    const nearest=palette.reduce((best,color)=>{const d=(r-color[0])**2+(g-color[1])**2+(b-color[2])**2;return d<best.d?{d,value:color[3]}:best;},{d:Infinity,value:0});
    return {title:'Reflectivity',value:`≈ ${nearest.value} dBZ · ${nearest.value<20?'very light return':nearest.value<40?'light return':nearest.value<50?'moderate return':'strong return'}`};
  }
  if(product==='sr_bvel'){
    let hue=0;if(delta){if(max===r)hue=60*((g-b)/delta%6);else if(max===g)hue=60*((b-r)/delta+2);else hue=60*((r-g)/delta+4);if(hue<0)hue+=360;}
    let knots=(120-hue)/120*64;if(hue>240)knots=(360-hue)/120*64;knots=Math.max(-64,Math.min(64,knots));
    const unit=$('#windUnits').value,converted=unit==='kt'?knots:unit==='kmh'?knots*1.852:knots*1.15078;
    return {title:'Radial velocity',value:`≈ ${Math.round(converted)} ${unit} ${knots<0?'toward radar':'away from radar'}`};
  }
  if(product==='bdhc'){
    const label=max===r?'Mixed / ice':max===g?'Rain':max===b?'Snow':'Precipitation type';
    return {title:'Precipitation type',value:`${label} · radar return present`};
  }
  const unit=$('#precipUnits').value;
  if(sample.gray_index!==undefined||sample.gray_band!==undefined){const raw=Number(sample.gray_index??sample.gray_band);return {title:product==='boha'?'1-hour rainfall':'Storm total rainfall',value:`${raw.toFixed(1)} ${unit}`};}
  return {title:product==='boha'?'1-hour rainfall':'Storm total rainfall',value:'Radar return present · value not reported by this scan'};
}
function positionProbe(point){const box=$('#radarProbe'),size=map.getSize(),width=box.offsetWidth||132,height=box.offsetHeight||42;let left=point.x+12,top=point.y-height/2;if(left+width>size.x-8)left=point.x-width-12;if(top<68)top=point.y+12;if(top+height>size.y-14)top=point.y-height-12;box.style.left=`${Math.max(8,left)}px`;box.style.top=`${Math.max(8,top)}px`;}
async function requestRadarSample(latlng,point){
  if(!$('#probeSetting').checked)return;
  const box=$('#radarProbe');positionProbe(point);box.classList.remove('hidden');
  if(!currentRadarSite||!siteRadarLayer){$('#probeTitle').textContent='NWS radar readout';$('#probeValue').textContent='Select a U.S. NWS radar for point values.';return;}
  const product=$('#radarProductSelect').value,frame=radarFrames[radarIndex],time=typeof frame==='string'?frame:frame?.time?new Date(frame.time*1000).toISOString():'';
  if(!time){$('#probeTitle').textContent='Radar readout';$('#probeValue').textContent='Waiting for a radar scan…';return;}
  const longitude=((latlng.lng+180)%360+360)%360-180,key=`${currentRadarSite.properties.id}:${product}:${time}:${latlng.lat.toFixed(3)}:${longitude.toFixed(3)}`;if(key===lastProbeKey)return;lastProbeKey=key;
  if(probeRequest)probeRequest.abort();probeRequest=new AbortController();
  $('#probeTitle').textContent=radarProducts[product]||'Radar';$('#probeValue').textContent='Sampling…';
  try{const params=new URLSearchParams({site:currentRadarSite.properties.id.toLowerCase(),product,time,lon:String(longitude),lat:String(latlng.lat),z:String(Math.round(map.getZoom()))});const response=await fetch(`/api/radar-sample?${params}`,{signal:probeRequest.signal});if(!response.ok)throw new Error('unavailable');const result=await response.json();if(key!==lastProbeKey)return;const description=describeRadarSample(result.sample,product);$('#probeTitle').textContent=description.title;$('#probeValue').textContent=description.value;positionProbe(point);}
  catch(error){if(error.name!=='AbortError'&&key===lastProbeKey)$('#probeValue').textContent='Radar readout temporarily unavailable.';}
}
function queueRadarSample(event){if(!$('#probeSetting').checked||pickerMode!=='mouse'||map.dragging?.moving())return;clearTimeout(probeTimer);probePoint=event.containerPoint;probeTimer=setTimeout(()=>requestRadarSample(event.latlng,probePoint),180);}
function setPanelOpen(id,open){const panel=$(`#${id}`);if(panel)panel.classList.toggle(id==='alertsPanel'?'open':'hidden',open);if(id==='alertsPanel'){$('#alertsTab').classList.toggle('active',open);$('#mapTab').classList.toggle('active',!open&&!modelEnabled);if(open)$('#modelsTab').classList.remove('active');}}
function openAlerts(){setPanelOpen('alertsPanel',true);$('#layersPanel').classList.add('hidden');}
function selectAlert(id) {const feature=alerts.find(f=>(f.properties||{}).id===id);if(!feature){showToast('This alert is no longer active.');return;}if(feature.geometry){const bounds=L.geoJSON(feature).getBounds();if(bounds.isValid()){setPanelOpen('alertsPanel',false);$('#mapTab').classList.add('active');$('#alertsTab').classList.remove('active');map.flyToBounds(bounds,{paddingTopLeft:[70,105],paddingBottomRight:[55,130],maxZoom:8,duration:.7});setTimeout(()=>showAlertPopup([feature],bounds.getCenter(),id),760);}}else{showToast('NWS has not published a boundary for this alert.');} }
function setDarkMode(on,persist=true){const wasDark=darkMode;darkMode=!!on;document.querySelector('.app-shell').classList.toggle('dark-theme',darkMode);$$('[data-dark-mode]').forEach(button=>button.classList.toggle('selected',(button.dataset.darkMode==='on')===darkMode));if(darkMode&&!wasDark){if(activeBaseMap!=='dark')styleBeforeDark=activeBaseMap;setMapStyle('dark',false);}else if(!darkMode&&wasDark&&activeBaseMap==='dark')setMapStyle(styleBeforeDark==='dark'?'streets':styleBeforeDark,false);if(persist)try{localStorage.setItem('tempest-dark-mode',String(darkMode));}catch{}}
function setMapRegion(region,persist=true){mapRegion=['auto','us','global'].includes(region)?region:'auto';$('#regionSelect').value=mapRegion;$('#regionDescription').textContent=mapRegion==='global'?'Worldwide view and metric units. NWS alert coverage remains U.S.-based.':'Automatic follows your device time zone; U.S. alerts and imperial units are used.';if(persist){const metric=mapRegion==='global';$('#windUnits').value=metric?'kmh':'mph';$('#precipUnits').value=metric?'mm':'in';try{localStorage.setItem('tempest-region',mapRegion);localStorage.setItem('tempest-wind-units',$('#windUnits').value);localStorage.setItem('tempest-precip-units',$('#precipUnits').value);}catch{}updateRadarScale();lastProbeKey='';if(pickerMode==='center')sampleMapCenter();mapRegion==='global'?map.flyTo([22,-18],2.05,{duration:.55}):map.flyTo([39,-97],3.3,{duration:.55});}}
function setTimeFormat(format,persist=true){timeFormat=format==='24'?'24':'12';$$('[data-time-format]').forEach(button=>button.classList.toggle('selected',button.dataset.timeFormat===timeFormat));if(persist)try{localStorage.setItem('tempest-time-format',timeFormat);}catch{}const frame=radarFrames[radarIndex];if(frame){const stamp=currentRadarSite&&typeof frame==='string'?clockTime(frame):radarFrameLabel(frame);$('#radarTime').textContent=stamp;$('#scaleTime').textContent=stamp;}if($('#refreshText').textContent.startsWith('Updated'))$('#refreshText').textContent=`Updated ${clockTime(new Date())}`;}
function setPopupMode(mode,persist=true){popupMode=mode==='single'?'single':'list';$$('[data-popup-mode]').forEach(button=>button.classList.toggle('selected',button.dataset.popupMode===popupMode));if(persist)try{localStorage.setItem('tempest-popup-mode',popupMode);}catch{}if(activeAlertPopup?.isOpen())renderAlertPopup();}
function setPopupDrag(enabled,persist=true){popupDragEnabled=!!enabled;$('#popupDragSetting').checked=popupDragEnabled;if(persist)try{localStorage.setItem('tempest-popup-drag',String(popupDragEnabled));}catch{}if(activeAlertPopup?.isOpen())renderAlertPopup();}
function enablePopupDrag(event){if(!popupDragEnabled)return;const root=event.popup.getElement(),handle=root?.querySelector('.popup-drag-handle');if(!root||!handle)return;handle.classList.remove('hidden');handle.onpointerdown=e=>{e.preventDefault();e.stopPropagation();const startX=e.clientX,startY=e.clientY,transform=new DOMMatrix(getComputedStyle(root).transform==='none'?'matrix(1,0,0,1,0,0)':getComputedStyle(root).transform);root.setPointerCapture(e.pointerId);const move=ev=>{root.style.transform=`translate3d(${transform.m41+ev.clientX-startX}px,${transform.m42+ev.clientY-startY}px,0)`;};const up=()=>{root.removeEventListener('pointermove',move);root.removeEventListener('pointerup',up);};root.addEventListener('pointermove',move);root.addEventListener('pointerup',up,{once:true});};}
async function getJSON(path){const response=await fetch(path,{headers:{Accept:'application/geo+json'}});if(!response.ok)throw new Error(`${path} returned ${response.status}`);return response.json();}
function showAlertsFailure(){
  const box=$('#alertResults');box.querySelector('.alerts-failure')?.remove();box.querySelector(':scope > .loading:only-child')?.remove();
  const note=document.createElement('div');note.className='loading alerts-failure';
  note.textContent=alerts.length?'Couldn’t update alerts. This list may be out of date. Check weather.gov.':'Couldn’t load alerts. This does not mean there are none. Check weather.gov.';
  box.prepend(note);showToast('NWS alerts could not be updated.');
}
async function loadData(){
  $('#refreshText').textContent='Updating';$('#refresh').classList.add('spinning');
  const [alertResult,radarSiteResult]=await Promise.allSettled([getJSON('/api/alerts'),radarSites.length?Promise.resolve(null):getJSON('/api/radar-sites?v=2')]);const errors=[];
  if(stationsEnabled&&Date.now()-stationsLoadedAt>600000)getJSON('/api/stations').then(renderStations).catch(()=>{});
  if(radarSiteResult.status==='fulfilled'){if(radarSiteResult.value)renderRadarSites(radarSiteResult.value);}else errors.push('NWS radar sites');
  if(alertResult.status==='fulfilled'){alerts=normalizedAlerts(alertResult.value);alertLayer.clearLayers();alertLayer.addData({type:'FeatureCollection',features:alerts.filter(f=>f.geometry)});updateTornadoLayer();$('#alertCount').textContent=alerts.length.toLocaleString();$('#drawerCount').textContent=alerts.length.toLocaleString();renderAlerts();}else{errors.push('NWS alerts');showAlertsFailure();}
  $('#refreshText').textContent=errors.length?`Unavailable: ${errors.join(', ')}`:`Updated ${clockTime(new Date())}`;
  $('#mapDataTime').textContent=errors.length?'Some data unavailable':'Radar directory updated';$('#refresh').classList.remove('spinning');$('#mapLoading').classList.add('hidden');
}
$('#toggleRadar').addEventListener('click',e=>{radarEnabled=!e.currentTarget.classList.contains('on');setLayerButton(e.currentTarget,radarEnabled);if(radarEnabled){if(currentRadarSite&&siteRadarLayer)siteRadarLayer.addTo(map);else if(radarFrames.length)radarLayer.addTo(map);}else{map.removeLayer(radarLayer);if(siteRadarLayer)map.removeLayer(siteRadarLayer);}});
$('#radarPlay').addEventListener('click',toggleRadarPlayback);
$('#radarSlider').addEventListener('input',e=>{stopRadar();setRadarFrame(Number(e.currentTarget.value));});
$('#radarSiteSelect').addEventListener('change',e=>chooseRadarSite(e.target.value,true));
$('#radarProductSelect').addEventListener('change',()=>{updateRadarScale();loadSiteRadar();});
$('#toggleRadarSites').addEventListener('click',e=>{const on=!e.currentTarget.classList.contains('on');setLayerButton(e.currentTarget,on);if(on)map.addLayer(radarSitesLayer);else map.removeLayer(radarSitesLayer);});
$('#toggleAlerts').addEventListener('click',e=>{const on=!e.currentTarget.classList.contains('on');setLayerButton(e.currentTarget,on);if(on)map.addLayer(alertLayer);else map.removeLayer(alertLayer);});
$('#toggleTornadoes').addEventListener('click',e=>{tornadoesEnabled=!e.currentTarget.classList.contains('on');setLayerButton(e.currentTarget,tornadoesEnabled);if(tornadoesEnabled){updateTornadoLayer();map.addLayer(tornadoLayer);}else map.removeLayer(tornadoLayer);});
$('#toggleStormCells').addEventListener('click',e=>{stormCellsEnabled=!e.currentTarget.classList.contains('on');setLayerButton(e.currentTarget,stormCellsEnabled);if(stormCellsEnabled){map.addLayer(stormCellLayer);if(stormData){stormCellHitLayer.addTo(map);}else loadStormData();}else{map.removeLayer(stormCellLayer);map.removeLayer(stormCellHitLayer);}syncStormRefresh();});
$('#toggleStormTracks').addEventListener('click',e=>{stormTracksEnabled=!e.currentTarget.classList.contains('on');setLayerButton(e.currentTarget,stormTracksEnabled);if(stormTracksEnabled){map.addLayer(stormTrackLayer);if(!stormData)loadStormData();}else map.removeLayer(stormTrackLayer);syncStormRefresh();});
$('#toggleLightning').addEventListener('click',e=>{lightningEnabled=!e.currentTarget.classList.contains('on');setLayerButton(e.currentTarget,lightningEnabled);if(lightningEnabled){map.addLayer(lightningLayer);if(!stormData)loadStormData();}else map.removeLayer(lightningLayer);syncStormRefresh();});
$('#toggleOutages').addEventListener('click',e=>{outagesEnabled=!e.currentTarget.classList.contains('on');setLayerButton(e.currentTarget,outagesEnabled);if(outagesEnabled){if(outageData)map.addLayer(outageLayer);else loadOutageData();}else map.removeLayer(outageLayer);syncOutageRefresh();});
$('#toggleRangeRings').addEventListener('click',e=>{rangeRingsEnabled=!e.currentTarget.classList.contains('on');setLayerButton(e.currentTarget,rangeRingsEnabled);if(rangeRingsEnabled&&!currentRadarSite){rangeRingsEnabled=false;setLayerButton(e.currentTarget,false);showToast('Select a radar tower to view its range rings.');return;}updateTowerRange();});
$('#openAlertsFromLayers').addEventListener('click',()=>{openAlerts();$('#layersPanel').classList.add('hidden');$('#alertsTab').classList.add('active');$('#mapTab').classList.remove('active');});
$('#toggleWeatherStations').addEventListener('click',e=>{stationsEnabled=!e.currentTarget.classList.contains('on');setLayerButton(e.currentTarget,stationsEnabled);updateMapCount();if(stationsEnabled){if(!stations.length)getJSON('/api/stations').then(renderStations).catch(()=>showToast('Weather stations are temporarily unavailable.'));else map.addLayer(stationLayer);}else map.removeLayer(stationLayer);});
$('#toggleNwr').addEventListener('click',e=>{nwrEnabled=!e.currentTarget.classList.contains('on');setLayerButton(e.currentTarget,nwrEnabled);if(nwrEnabled){if(!nwrStations.length)getJSON('/api/nwr-stations').then(renderNwrStations).catch(()=>showToast('NOAA radio stations are temporarily unavailable.'));else syncNwrLayer();}else map.removeLayer(nwrLayer);});
$$('[data-map-style]').forEach(button=>button.addEventListener('click',()=>setMapStyle(button.dataset.mapStyle)));
$('#settingsBtn').addEventListener('click',()=>{setModelView(false);const panel=$('#settingsPanel');panel.classList.toggle('hidden');$('#layersPanel').classList.add('hidden');setPanelOpen('alertsPanel',false);});
$('#modelsTab').addEventListener('click',()=>{setModelView(true);if(modelCode==='hrrr'&&map.getZoom()<5.2)map.flyTo([39,-98],5.2,{duration:.6});});
$('#mapTab').addEventListener('click',()=>{setModelView(false);setPanelOpen('alertsPanel',false);$('#layersPanel').classList.add('hidden');$('#mapTab').classList.add('active');$('#alertsTab').classList.remove('active');});
$('#modelSelect').addEventListener('change',()=>{updateModelControls();if(modelCode==='hrrr'&&map.getZoom()<5.2)map.flyTo([39,-98],5.2,{duration:.6});});
$('#modelVariable').addEventListener('change',updateModelControls);$('#windBarbsToggle').addEventListener('change',updateModelControls);$('#modelHour').addEventListener('input',e=>{if(modelVariable==='composite'){compositeFrameIndex=Number(e.target.value);applyCompositeFrame();return;}modelHour=Number(e.target.value);$('#modelHourLabel').textContent=`+${modelHour}h`;if(modelData)drawModelGrid();else scheduleModelGrid(100);});
$('#modelRefresh').addEventListener('click',()=>{if(!modelEnabled)setModelView(true);else loadModelGrid();});
$('#probeSetting').addEventListener('change',e=>setProbeVisible(e.target.checked));
$('#probeToggle').addEventListener('click',()=>{setProbeVisible(!$('#probeSetting').checked);});
$('#windUnits').addEventListener('change',()=>{lastProbeKey='';updateRadarScale();try{localStorage.setItem('tempest-wind-units',$('#windUnits').value);}catch{}if(pickerMode==='center')sampleMapCenter();});$('#precipUnits').addEventListener('change',()=>{lastProbeKey='';updateRadarScale();try{localStorage.setItem('tempest-precip-units',$('#precipUnits').value);}catch{}if(pickerMode==='center')sampleMapCenter();});
$('#settingsLocate').addEventListener('click',()=>{showMyLocation();$('#settingsPanel').classList.add('hidden');});
$$('[data-dark-mode]').forEach(button=>button.addEventListener('click',()=>setDarkMode(button.dataset.darkMode==='on')));
$$('[data-picker-mode]').forEach(button=>button.addEventListener('click',()=>setPickerMode(button.dataset.pickerMode)));
$$('[data-time-format]').forEach(button=>button.addEventListener('click',()=>setTimeFormat(button.dataset.timeFormat)));
$$('[data-popup-mode]').forEach(button=>button.addEventListener('click',()=>setPopupMode(button.dataset.popupMode)));
$('#regionSelect').addEventListener('change',e=>setMapRegion(e.target.value));$('#popupDragSetting').addEventListener('change',e=>setPopupDrag(e.target.checked));
$('#scaleGradient').addEventListener('pointermove',showScaleReadout);$('#scaleGradient').addEventListener('pointerleave',()=>{$('#scaleReadout').classList.remove('visible');$('#scaleIndicator').classList.remove('visible');});
map.on('mousemove',queueRadarSample);map.on('mouseout',()=>{clearTimeout(probeTimer);if(probeRequest)probeRequest.abort();lastProbeKey='';});
map.on('moveend',()=>{lastProbeKey='';if(pickerMode==='center'&&$('#probeSetting').checked)sampleMapCenter();scheduleModelGrid();});
map.on('zoomend',()=>{syncNwrLayer();refreshRadarSiteIcons();lastProbeKey='';if(pickerMode==='center'&&$('#probeSetting').checked)sampleMapCenter();scheduleModelGrid();});
map.on('popupopen',event=>{if(event.popup===activeAlertPopup)enablePopupDrag(event);});
map.on('popupclose',event=>{if(event.popup===activeAlertPopup){activeAlertPopup=null;alertPopupFeatures=[];}});
$('#alertsTab').addEventListener('click',()=>{setModelView(false);$('#mapTab').classList.remove('active');$('#modelsTab').classList.remove('active');$('#alertsTab').classList.add('active');openAlerts();});
$('#menuBtn').addEventListener('click',()=>{setModelView(false);const panel=$('#layersPanel');panel.classList.toggle('hidden');$('#settingsPanel').classList.add('hidden');setPanelOpen('alertsPanel',false);});
$$('[data-close]').forEach(button=>button.addEventListener('click',()=>{const id=button.dataset.close;if(id==='alertsPanel')setPanelOpen(id,false);else if(id==='modelsPanel')setModelView(false);else $(`#${id}`).classList.add('hidden');}));
$('#refresh').addEventListener('click',()=>{loadData();loadRadar();if(currentRadarSite?.properties.nwsProductsAvailable)loadSiteRadar();});$('#homeView').addEventListener('click',()=>{map.flyTo([22,-18],2.05,{duration:.55});setPanelOpen('alertsPanel',false);});$('#locateBtn').addEventListener('click',showMyLocation);
$('#zoomIn').addEventListener('click',()=>map.zoomIn());$('#zoomOut').addEventListener('click',()=>map.zoomOut());
$('#search').addEventListener('keydown',e=>{if(e.key==='Enter'){const code=e.target.value.trim().toUpperCase();if(!code)return;const radarFeature=radarSites.find(f=>String(f.properties.id).toUpperCase()===code);if(!radarFeature){showToast(`No radar site found for ${code}.`);return;}chooseRadarSite(code,true);const [lon,lat]=radarFeature.geometry.coordinates;map.flyTo([lat,lon],Math.max(6,map.getZoom()),{duration:.65});e.target.blur();setPanelOpen('alertsPanel',false);$('#mapTab').classList.add('active');$('#alertsTab').classList.remove('active');}});
document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();$('#search').focus();}if(e.key==='Escape'){setModelView(false);setPanelOpen('alertsPanel',false);$('#layersPanel').classList.add('hidden');$('#settingsPanel').classList.add('hidden');$('#search').blur();}});
document.addEventListener('click',e=>{if(!e.target.closest('#layersPanel')&&!e.target.closest('#menuBtn'))$('#layersPanel').classList.add('hidden');if(!e.target.closest('#settingsPanel')&&!e.target.closest('#settingsBtn'))$('#settingsPanel').classList.add('hidden');});
try{const savedStyle=localStorage.getItem('tempest-map-style');if(savedStyle&&baseMaps[savedStyle])setMapStyle(savedStyle);styleBeforeDark=savedStyle&&savedStyle!=='dark'?savedStyle:'streets';const wind=localStorage.getItem('tempest-wind-units'),precip=localStorage.getItem('tempest-precip-units');if(wind&&$('#windUnits').querySelector(`[value="${wind}"]`))$('#windUnits').value=wind;if(precip&&$('#precipUnits').querySelector(`[value="${precip}"]`))$('#precipUnits').value=precip;setPickerMode(localStorage.getItem('tempest-picker-mode')||'center');setTimeFormat(localStorage.getItem('tempest-time-format')||'12',false);setMapRegion(localStorage.getItem('tempest-region')||'auto',false);setPopupMode(localStorage.getItem('tempest-popup-mode')||'list',false);setPopupDrag(localStorage.getItem('tempest-popup-drag')==='true',false);setDarkMode(localStorage.getItem('tempest-dark-mode')==='true',false);setProbeVisible(localStorage.getItem('tempest-probe')==='true');}catch{}
updateRadarScale();
if(!new URLSearchParams(location.search).has('bare'))loadData(),loadRadar();if(!location.search.includes('bare')){setInterval(loadData,120000);setInterval(loadRadar,600000);}setInterval(()=>{if(currentRadarSite&&siteRadarLayer&&!radarTimer&&radarIndex===radarFrames.length-1)loadSiteRadar();},120000);

// iOS-style defaults: dark unless the person chose otherwise; lighter effects while the map moves
try{if(localStorage.getItem('tempest-dark-mode')===null)setDarkMode(true,false);}catch{}

// Oregon TripCheck cameras: canvas dots, drawn only when zoomed in and near the screen
const cameraIcon=L.divIcon({className:'camera-icon',iconSize:[24,24],iconAnchor:[12,12],popupAnchor:[0,-12],html:'<svg viewBox="0 0 24 24" width="14" height="14" fill="#fff"><path d="M9 4h6l1.5 2.5H20a2 2 0 012 2V18a2 2 0 01-2 2H4a2 2 0 01-2-2V8.5a2 2 0 012-2h3.5z"/><circle cx="12" cy="13" r="3.8" fill="#ff9f0a"/></svg>'});
const cameraLayer=L.layerGroup();let cameras=null,camerasOn=false;
function cameraPopup(c){const src=String(c.url).replace(/^http:/,'https:');return `<div class="camera-popup"><b>${escapeHTML(c.name)}</b><img src="${escapeHTML(src)}${src.includes('?')?'&':'?'}t=${Date.now()}" alt="Road camera view" width="260"><small>Image: ODOT TripCheck</small></div>`;}
function drawCameras(){if(!camerasOn||!cameras)return;const near=map.getBounds().pad(.2),show=map.getZoom()>=7;cameras.forEach(c=>{const visible=show&&near.contains([c.lat,c.lon]);if(!visible){if(c.dot)cameraLayer.removeLayer(c.dot);return;}c.dot||=L.marker([c.lat,c.lon],{icon:cameraIcon,title:c.name}).bindPopup(()=>cameraPopup(c),{maxWidth:290,minWidth:260});cameraLayer.addLayer(c.dot);});}
$('#toggleCameras').addEventListener('click',async e=>{const button=e.currentTarget;camerasOn=!camerasOn;setLayerButton(button,camerasOn);if(!camerasOn){map.removeLayer(cameraLayer);return;}cameraLayer.addTo(map);try{if(!cameras){const response=await fetch('/api/cameras'),data=await response.json();if(!response.ok)throw new Error(data.error);cameras=data;}drawCameras();if(map.getZoom()<7)showToast('Zoom in on Oregon to see cameras.');}catch(error){camerasOn=false;setLayerButton(button,false);showToast(error.message);}});
map.on('moveend',drawCameras);

// Home tab: weather for the current location (NWS covers the U.S. only)
let homeRun=0;
const dayName=value=>new Date(value).toLocaleDateString(undefined,{weekday:'short'});
const rain=p=>`${p.probabilityOfPrecipitation?.value??0}%`;
function homeSection(id,title,html){const el=$(`#home-${id}`);if(el)el.innerHTML=`<h3>${title}</h3>${html}`;}
async function homeFill(run,id,title,work){try{const html=await work();if(run===homeRun)homeSection(id,title,html);}catch{if(run===homeRun)homeSection(id,title,'<p>Couldn’t load this. Tap ↻ to try again.</p>');}}
function currentPosition(){return new Promise((resolve,reject)=>navigator.geolocation?navigator.geolocation.getCurrentPosition(resolve,reject,{timeout:10000,maximumAge:300000}):reject());}
async function loadHome(){
  const run=++homeRun,body=$('#homeBody');$('#homePlace').textContent='Home';body.innerHTML='<p>Finding your location…</p>';
  let lat,lon;
  try{({latitude:lat,longitude:lon}=(await currentPosition()).coords);}catch{if(run===homeRun)body.innerHTML='<p>Location is off. Allow it for this site in your browser, then tap ↻.</p>';return;}
  if(run!==homeRun||$('#homePanel').classList.contains('hidden'))return;
  showHomeSpot(lat,lon);
  const at=`${lat.toFixed(4)},${lon.toFixed(4)}`;
  let point;
  try{point=(await getJSON(`https://api.weather.gov/points/${at}`)).properties;}catch{if(run===homeRun)body.innerHTML='<p>No forecast for this spot. The National Weather Service covers the U.S. only.</p>';return;}
  if(run!==homeRun)return;
  const city=point.relativeLocation?.properties;if(city)$('#homePlace').textContent=`${city.city}, ${city.state}`;
  body.innerHTML=['alerts','hourly','daily','outlooks'].map(id=>`<section class="home-card" id="home-${id}"><p>Loading…</p></section>`).join('');
  homeFill(run,'alerts','Alerts',async()=>{const list=(await getJSON(`https://api.weather.gov/alerts/active?point=${at}`)).features;return list.length?list.map(({properties:p})=>`<details><summary>${escapeHTML(p.event)}</summary><p>${escapeHTML(p.headline||'')}</p><p class="home-text">${escapeHTML(p.description||'')}</p></details>`).join(''):'<p>No active alerts here.</p>';});
  homeFill(run,'hourly','Hourly',async()=>{hourlyPeriods=(await getJSON(point.forecastHourly)).properties.periods.filter(p=>Date.parse(p.endTime)>Date.now()).slice(0,24);return `<div class="home-pills">${Object.entries(hourlyViews).map(([key,[label]])=>`<button data-hourly="${key}" aria-pressed="${key===hourlyView}">${label}</button>`).join('')}</div><div class="home-hours">${hourlyCells()}</div>`;});
  homeFill(run,'daily','Daily',async()=>(await getJSON(point.forecast)).properties.periods.map(p=>`<details><summary><i>${weatherIcon(p)}</i><span>${escapeHTML(p.name)}</span><small>${rain(p)}</small><b>${p.temperature}°</b></summary><p>${escapeHTML(p.detailedForecast)}</p></details>`).join(''));
  homeFill(run,'outlooks','Outlooks',async()=>{
    const [days,hwo]=await Promise.allSettled([getJSON('/api/outlooks'),getJSON(`https://api.weather.gov/products/types/HWO/locations/${point.cwa}`).then(list=>list['@graph'].length?getJSON(list['@graph'][0]['@id']):null)]);
    const storms=days.status==='fulfilled'?days.value.map((day,i)=>{const hit=day.features.filter(f=>alertContains(f,{lat,lng:lon})).sort((a,b)=>b.properties.DN-a.properties.DN)[0];return `<p><b>${i?dayName(Date.now()+i*864e5):'Today'}</b> ${escapeHTML(hit?.properties.LABEL2||'No thunderstorm risk outlined')}</p>`;}).join(''):'<p>Storm outlooks are unavailable.</p>';
    const text=hwo.status==='fulfilled'&&hwo.value?`<details><summary>Hazardous weather outlook</summary><p>Issued ${escapeHTML(prettyTime(hwo.value.issuanceTime))}. Covers the whole forecast region.</p><p class="home-text">${escapeHTML(hwo.value.productText)}</p></details>`:'';
    return storms+text;});
}
function setHome(open){$('#homePanel').classList.toggle('hidden',!open);$('#homeTab').classList.toggle('active',open);if(open){setModelView(false);setPanelOpen('alertsPanel',false);$('#layersPanel').classList.add('hidden');$('#mapTab').classList.remove('active');loadHome();}else $('#mapTab').classList.add('active');}
$('#homeTab').addEventListener('click',()=>setHome(true));
$('#homeClose').addEventListener('click',()=>setHome(false));
$('#homeRefresh').addEventListener('click',loadHome);
['#mapTab','#modelsTab','#alertsTab'].forEach(id=>$(id).addEventListener('click',()=>{$('#homePanel').classList.add('hidden');$('#homeTab').classList.remove('active');}));

// hourly view options and weather icons
let hourlyPeriods=[],hourlyView='temp';
function weatherIcon(p){const t=String(p.shortForecast).toLowerCase(),night=p.isDaytime===false;return /thunder/.test(t)?'⛈️':/snow|flurr|sleet|ice|freezing/.test(t)?'🌨️':/rain|shower|drizzle/.test(t)?'🌧️':/fog|haze|smoke/.test(t)?'🌫️':/wind|breezy/.test(t)?'💨':/mostly cloudy|overcast|^cloudy/.test(t)?'☁️':/partly|mostly sunny|mostly clear/.test(t)?(night?'☁️':'⛅'):night?'🌙':'☀️';}
function feelsLike(p){const t=p.temperature,wind=parseFloat(p.windSpeed)||0,rh=p.relativeHumidity?.value;if(t>=80&&rh!=null){const hi=-42.379+2.04901523*t+10.14333127*rh-.22475541*t*rh-.00683783*t*t-.05481717*rh*rh+.00122874*t*t*rh+.00085282*t*rh*rh-.00000199*t*t*rh*rh;return Math.round(Math.max(t,hi));}return Math.round(windChillF(t,wind));}
const hourlyViews={temp:['Temp',p=>`${p.temperature}°`],feels:['Feels like',p=>`${feelsLike(p)}°`],dew:['Dew point',p=>p.dewpoint?.value==null?'—':`${Math.round(p.dewpoint.value*9/5+32)}°`],rain:['Precip %',rain],humidity:['Humidity',p=>p.relativeHumidity?.value==null?'—':`${p.relativeHumidity.value}%`],wind:['Wind',p=>`${escapeHTML(p.windDirection||'')}<br>${escapeHTML(p.windSpeed||'—')}`]};
function hourlyCells(){return hourlyPeriods.map(p=>`<div><small>${clockTime(new Date(p.startTime))}</small><i>${weatherIcon(p)}</i><b>${hourlyViews[hourlyView][1](p)}</b></div>`).join('');}
$('#homeBody').addEventListener('click',event=>{const button=event.target.closest('[data-hourly]');if(!button)return;hourlyView=button.dataset.hourly;$$('[data-hourly]').forEach(b=>b.setAttribute('aria-pressed',b===button));$('.home-hours').innerHTML=hourlyCells();});

// zoom to the current location, keeping it clear of the Home panel on wide screens
let homeDot=null;
function showHomeSpot(lat,lon){const zoom=9,width=$('#homePanel').offsetWidth,shift=innerWidth>700?width/2:0;map.flyTo(map.unproject(map.project([lat,lon],zoom).subtract([shift,0]),zoom),zoom,{duration:1.2});homeDot?.remove();homeDot=L.circleMarker([lat,lon],{radius:8,weight:3,color:'#fff',fillColor:'#0a84ff',fillOpacity:1}).addTo(map);}
// remember layers, map style and hourly view between visits
function savePrefs(){const layers={};$$('.layer-option[id]').forEach(b=>layers[b.id]=b.classList.contains('on'));try{localStorage.setItem('tempest-prefs',JSON.stringify({layers,style:activeBaseMap,hourly:hourlyView}));}catch{}}
try{const saved=JSON.parse(localStorage.getItem('tempest-prefs'));if(saved){if(baseMaps[saved.style])setMapStyle(saved.style,false);if(hourlyViews[saved.hourly])hourlyView=saved.hourly;Object.entries(saved.layers||{}).forEach(([id,on])=>{const b=document.getElementById(id);if(b&&b.classList.contains('on')!==on)b.click();});}}catch{}
document.addEventListener('click',event=>{if(event.target.closest('.layer-option,[data-map-style],[data-dark-mode],[data-hourly]'))setTimeout(savePrefs);});
