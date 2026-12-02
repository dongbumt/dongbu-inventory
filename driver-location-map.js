(function(){
  'use strict';

  let map = null;
  let resizeObserver = null;
  let markers = [];

  function setNotice(notice, message){
    notice.textContent = message;
    notice.hidden = !message;
  }

  function clear(){
    resizeObserver?.disconnect();
    resizeObserver = null;
    map?.remove();
    map = null;
    markers = [];
    const container = document.getElementById('da-location-history-map');
    const notice = document.getElementById('da-location-history-map-status');
    if(container) container.hidden = true;
    if(notice) setNotice(notice, '');
  }

  function render(points){
    clear();
    const container = document.getElementById('da-location-history-map');
    const notice = document.getElementById('da-location-history-map-status');
    const leaflet = window.L;
    if(!container || !notice || !points.length) return false;
    if(!leaflet){
      setNotice(notice, '지도를 불러오지 못했습니다. 아래 목록에서 기록 위치를 확인할 수 있습니다.');
      return false;
    }

    try{
      container.hidden = false;
      const routeMap = map = leaflet.map(container, {scrollWheelZoom:false, maxZoom:19});
      routeMap.attributionControl.setPrefix(false);
      const tiles = leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom:19,
        referrerPolicy:'strict-origin-when-cross-origin',
        attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      });
      tiles.on('loading', ()=>setNotice(notice, ''));
      tiles.on('tileerror', ()=>setNotice(notice, '지도 배경을 일부 불러오지 못했습니다. 기록 지점과 연결선은 확인할 수 있습니다.'));
      tiles.addTo(routeMap);

      const coordinates = points.map(point=>point.coordinates);
      const bounds = leaflet.latLngBounds(coordinates);
      const byCoordinates = new Map();
      points.forEach((point, index)=>{
        const key = point.coordinates.join(',');
        if(!byCoordinates.has(key)) byCoordinates.set(key, []);
        byCoordinates.get(key).push({point, index});
      });
      if(byCoordinates.size > 1){
        leaflet.polyline(coordinates, {
          className:'driver-location-route', color:'#216493', opacity:.9,
          weight:4, smoothFactor:0, interactive:false
        }).addTo(routeMap);
      }

      const icon = leaflet.divIcon({className:'driver-location-marker', iconSize:[18,18]});
      for(const records of byCoordinates.values()){
        const first = records[0].point;
        const title = records.length === 1 ? first.label : `${first.label} 외 ${records.length-1}건`;
        const popup = document.createElement('div');
        popup.className = 'driver-location-popup';
        const heading = document.createElement('strong');
        heading.textContent = '기록 시각 (한국 시간)';
        popup.append(heading);
        for(const {point} of records){
          const time = document.createElement('time');
          time.dateTime = point.dateTime;
          time.textContent = point.label;
          popup.append(time);
        }

        const marker = leaflet.marker(first.coordinates, {icon, title, riseOnHover:true})
          .bindPopup(popup, {maxHeight:210});
        marker.on('add', ()=>marker.getElement()?.setAttribute('aria-label', title));
        marker.addTo(routeMap);
        for(const {index} of records) markers[index] = marker;
      }

      let fitted = false;
      const updateSize = ()=>{
        if(map !== routeMap || !container.clientWidth || !container.clientHeight) return;
        if(fitted) routeMap.invalidateSize({animate:false});
        else {
          routeMap.fitBounds(bounds, {maxZoom:16, padding:[28,28], animate:false});
          fitted = true;
        }
      };
      resizeObserver = new ResizeObserver(updateSize);
      resizeObserver.observe(container);
      updateSize();
      return true;
    }catch(error){
      clear();
      setNotice(notice, '지도를 불러오지 못했습니다. 아래 목록에서 기록 위치를 확인할 수 있습니다.');
      console.warn('Driver location map failed:', error);
      return false;
    }
  }

  function focus(index){
    const marker = markers[index];
    if(!map || !marker) return;
    map.panInside(marker.getLatLng(), {padding:[28,28], animate:false});
    marker.openPopup();
    map.getContainer().scrollIntoView({block:'nearest'});
  }

  window.DBMTDriverLocationMap = {clear, render, focus};
})();
