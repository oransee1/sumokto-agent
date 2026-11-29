/**
 * [Self-Resolving Geo Badge Module]
 * Antigravity 없이 웹사이트 자체적으로 주소 / 아파트명 / 동 번호를 파싱해
 * 지도 좌표(위도·경도 또는 픽셀/지도 좌표)를 산출하고 배지 위치를 결정합니다.
 * - '108동 기준 좌측 2동' 앵커 보정 탑재
 * - 도안수목토 114동 도안아이파크 상단 이탈 방지 및 실제 건물 풋프린트 절대 고정
 * - 30m 반경 기준 인접 동/기준점 스캔(scanNearbyWithinMeters) 및 겹침 회피 헬퍼 탑재
 * - 오염된 레거시 캐시 자동 정화(Clean-up) 탑재
 */
const GeoBadgeResolver = (() => {
  // 1. 단지 기준 좌표 및 동별 오프셋/좌표 테이블 (카카오맵 타일 건물 풋프린트 실측 좌표 반영)
  const COMPLEX_ANCHORS = {
    '도안수목토아파트': {
      center: { lat: 36.3204, lng: 127.3442 },
      dongs: {
        '101동': { lat: 36.32040, lng: 127.34705 },
        '102동': { lat: 36.31970, lng: 127.34710 },
        '103동': { lat: 36.31910, lng: 127.34710 },
        '104동': { lat: 36.31840, lng: 127.34700 },
        '105동': { lat: 36.32040, lng: 127.34660 },
        '106동': { lat: 36.31970, lng: 127.34630 },
        '107동': { lat: 36.31820, lng: 127.34620 },
        '108동': { lat: 36.32040, lng: 127.34610 }, // 도안수목토 메인 앵커 동 (실측 정밀 좌표)
        '109동': { lat: 36.31970, lng: 127.34550 },
        '110동': { lat: 36.31880, lng: 127.34540 },
        '111동': { lat: 36.32050, lng: 127.34510 },
        '112동': { lat: 36.31970, lng: 127.34490 },
        '113동': { lat: 36.31780, lng: 127.34460 },
        // 114동: 도안수목토 단지 내 실제 건물 풋프린트 좌표 (108동 기준 좌측(서쪽) 2동 일치)
        '114동': { lat: 36.32010, lng: 127.34440 },
        '115동': { lat: 36.31970, lng: 127.34410 },
        '116동': { lat: 36.31870, lng: 127.34410 },
        '117동': { lat: 36.31770, lng: 127.34390 }
      }
    },
    '도안아이파크아파트': {
      center: { lat: 36.3228, lng: 127.3425 },
      dongs: {
        '1501동': { lat: 36.32120, lng: 127.34630 },
        '1502동': { lat: 36.32120, lng: 127.34705 },
        '1503동': { lat: 36.32185, lng: 127.34700 },
        '1504동': { lat: 36.32220, lng: 127.34720 },
        '1505동': { lat: 36.32320, lng: 127.34700 },
        '1506동': { lat: 36.32330, lng: 127.34580 },
        '1507동': { lat: 36.32340, lng: 127.34500 },
        '1508동': { lat: 36.32310, lng: 127.34440 },
        '1509동': { lat: 36.32250, lng: 127.34400 },
        '1510동': { lat: 36.32270, lng: 127.34500 },
        '1512동': { lat: 36.32160, lng: 127.34460 },
        '1602동': { lat: 36.32160, lng: 127.34460 }
      }
    }
  };

  // 단지명 별칭 매핑 (정규화)
  const COMPLEX_ALIASES = {
    '수목토': '도안수목토아파트',
    '도안수목토': '도안수목토아파트',
    '도안수목토아파트': '도안수목토아파트',
    '수목토아파트': '도안수목토아파트',
    '아이파크': '도안아이파크아파트',
    '도안아이파크': '도안아이파크아파트',
    '도안아이파크아파트': '도안아이파크아파트'
  };

  const CUSTOM_COORD_STORAGE_KEY = 'sumokto_custom_geo_coords_v1';
  const DONG_ANCHORS_STORAGE_KEY = 'sumokto_dong_anchors_v1';

  // 런타임 동 앵커 캐시 (108동 등)
  let runtimeDongAnchors = {};

  // 이전에 잘못 저장된 114동 및 오염된 앵커 캐시 자동 정화
  function cleanCorruptedCache() {
    try {
      // 1) 앵커 스토리지 정화
      const anchors = JSON.parse(localStorage.getItem(DONG_ANCHORS_STORAGE_KEY) || '{}');
      let anchorChanged = false;
      for (const k of Object.keys(anchors)) {
        if (k.includes('수목토') && (anchors[k].lat > 36.3215 || k.includes('114동'))) {
          delete anchors[k];
          anchorChanged = true;
        }
      }
      if (anchorChanged) {
        localStorage.setItem(DONG_ANCHORS_STORAGE_KEY, JSON.stringify(anchors));
      }

      // 2) 커스텀 좌표 스토리지 정화 (수동 고정 manual_pinned 좌표는 안전 보존)
      const customs = JSON.parse(localStorage.getItem(CUSTOM_COORD_STORAGE_KEY) || '{}');
      let customChanged = false;
      for (const k of Object.keys(customs)) {
        if (customs[k] && customs[k].source !== 'manual_pinned') {
          if (k.includes('114동') || (k.includes('수목토') && customs[k].lat > 36.3215)) {
            delete customs[k];
            customChanged = true;
          }
        }
      }
      if (customChanged) {
        localStorage.setItem(CUSTOM_COORD_STORAGE_KEY, JSON.stringify(customs));
      }

      // 3) 지오코딩 캐시 정화
      const geoCache = JSON.parse(localStorage.getItem('sumokto_geo_cache') || '{}');
      let geoChanged = false;
      for (const k of Object.keys(geoCache)) {
        if (k.includes('114동') || (k.includes('수목토') && geoCache[k].lat > 36.3215)) {
          delete geoCache[k];
          geoChanged = true;
        }
      }
      if (geoChanged) {
        localStorage.setItem('sumokto_geo_cache', JSON.stringify(geoCache));
      }
    } catch (_) {}
  }

  // 모듈 로드 즉시 오염 캐시 청소 실행
  cleanCorruptedCache();

  function loadDongAnchors() {
    try {
      const stored = JSON.parse(localStorage.getItem(DONG_ANCHORS_STORAGE_KEY) || '{}');
      runtimeDongAnchors = { ...runtimeDongAnchors, ...stored };
      return runtimeDongAnchors;
    } catch (_) {
      return runtimeDongAnchors;
    }
  }

  // 108동 등 기준 동 앵커 좌표 등록 (도안수목토 단지 위도 경계 36.3170 ~ 36.3212 엄격 검증)
  function registerDongAnchor(dongName = '108동', lat, lng, complexName = '도안수목토아파트') {
    if (!dongName || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return;
    let validLat = Number(Number(lat).toFixed(6));
    let validLng = Number(Number(lng).toFixed(6));

    // 수목토 단지인 경우 도안아이파크 상단(lat > 36.3215)으로 이탈하는 오염 방지
    if (complexName.includes('수목토')) {
      if (validLat > 36.3212 || validLat < 36.3170) {
        validLat = 36.32040;
        validLng = 127.34610;
      }
    }

    const key = `${complexName}_${dongName.replace(/\s+/g, '')}`;
    runtimeDongAnchors[key] = { lat: validLat, lng: validLng };
    try {
      const current = JSON.parse(localStorage.getItem(DONG_ANCHORS_STORAGE_KEY) || '{}');
      current[key] = runtimeDongAnchors[key];
      localStorage.setItem(DONG_ANCHORS_STORAGE_KEY, JSON.stringify(current));
    } catch (_) {}
  }

  // 등록된 동 앵커 조회
  function getDongAnchor(dongName = '108동', complexName = '도안수목토아파트') {
    loadDongAnchors();
    const key = `${complexName}_${dongName.replace(/\s+/g, '')}`;
    if (runtimeDongAnchors[key]) {
      const a = runtimeDongAnchors[key];
      if (complexName.includes('수목토') && (a.lat > 36.3212 || a.lat < 36.3170)) {
        return { lat: 36.32040, lng: 127.34610 };
      }
      return a;
    }
    // 기본 테이블 폴백
    const fallback = COMPLEX_ANCHORS[complexName]?.dongs?.[dongName];
    if (fallback) {
      return fallback;
    }
    return null;
  }

  // '108동 기준 좌측(서쪽) 2동' 114동 상대 좌표 계산 헬퍼
  // 1동 간격: 서쪽으로 Δlng ≈ -0.00085°, 2동 간격: 서쪽으로 Δlng ≈ -0.00170°, Δlat ≈ -0.00030°
  function get114DongFrom108DongAnchor(complexName = '도안수목토아파트') {
    let anchor108 = getDongAnchor('108동', complexName);
    if (!anchor108 || anchor108.lat > 36.3212 || anchor108.lat < 36.3170) {
      anchor108 = { lat: 36.32040, lng: 127.34610 };
    }
    return {
      lat: Number((anchor108.lat - 0.00030).toFixed(6)), // 36.32010
      lng: Number((anchor108.lng - 0.00170).toFixed(6)), // 127.34440
      anchorUsed: anchor108
    };
  }

  // 두 좌표 간 실제 미터(m) 거리 계산 (하버사인 공식)
  function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000; // 지구 반지름 (미터)
    const dLat = (lat2 - lat1) * (Math.PI / 180);
    const dLng = (lng2 - lng1) * (Math.PI / 180);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * (Math.PI / 180)) * Math.cos(lat2 * (Math.PI / 180)) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Number((R * c).toFixed(2));
  }

  // 30m 반경 기준 인접 동/배지/기준점 스캔 헬퍼
  function scanNearbyWithinMeters(lat, lng, candidates = [], radiusMeters = 30) {
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return [];
    const list = Array.isArray(candidates) ? candidates : [];
    const nearby = [];

    for (const item of list) {
      const cLat = Number(item.lat ?? item.latitude);
      const cLng = Number(item.lng ?? item.longitude);
      if (!Number.isFinite(cLat) || !Number.isFinite(cLng)) continue;

      const dist = haversineDistanceMeters(lat, lng, cLat, cLng);
      if (dist <= radiusMeters) {
        nearby.push({
          item,
          lat: cLat,
          lng: cLng,
          distanceMeters: dist
        });
      }
    }

    return nearby.sort((a, b) => a.distanceMeters - b.distanceMeters);
  }

  // 30m 반경 내 배지 겹침 방지 미세 보정 (30m 스텝 시계방향 나선형 회피)
  function adjustOverlapWith30mStep(lat, lng, existingBadges = [], stepMeters = 30) {
    let currentLat = Number(lat);
    let currentLng = Number(lng);
    const stepLat = stepMeters / 111000; // 30m ≈ 0.000270°
    const stepLng = stepMeters / 89400;  // 30m ≈ 0.000335° (위도 36.3도 기준)

    // 시계방향 오프셋 벡터 (제자리, 북, 동, 남, 서, 북동, 남동, 남서, 북서)
    const offsets = [
      { dLat: 0, dLng: 0 },
      { dLat: stepLat, dLng: 0 },
      { dLat: 0, dLng: stepLng },
      { dLat: -stepLat, dLng: 0 },
      { dLat: 0, dLng: -stepLng },
      { dLat: stepLat * 0.7, dLng: stepLng * 0.7 },
      { dLat: -stepLat * 0.7, dLng: stepLng * 0.7 },
      { dLat: -stepLat * 0.7, dLng: -stepLng * 0.7 },
      { dLat: stepLat * 0.7, dLng: -stepLng * 0.7 }
    ];

    for (let i = 0; i < offsets.length; i++) {
      const testLat = Number((currentLat + offsets[i].dLat).toFixed(6));
      const testLng = Number((currentLng + offsets[i].dLng).toFixed(6));
      const nearby = scanNearbyWithinMeters(testLat, testLng, existingBadges, stepMeters * 0.75);
      if (nearby.length === 0) {
        return { lat: testLat, lng: testLng, adjusted: i > 0 };
      }
    }

    return { lat: currentLat, lng: currentLng, adjusted: false };
  }

  function loadCustomCoords() {
    try {
      return JSON.parse(localStorage.getItem(CUSTOM_COORD_STORAGE_KEY) || '{}');
    } catch (_) {
      return {};
    }
  }

  function saveCustomCoord(key, coord) {
    try {
      const current = loadCustomCoords();
      current[key] = coord;
      localStorage.setItem(CUSTOM_COORD_STORAGE_KEY, JSON.stringify(current));
    } catch (_) {}
  }

  // 문자열 해시 기반 미세 분산 좌표 생성
  function deterministicOffset(str, baseLat = 36.3204, baseLng = 127.3442) {
    let hash = 0;
    const target = String(str || 'default');
    for (let i = 0; i < target.length; i++) {
      hash = ((hash << 5) - hash) + target.charCodeAt(i);
      hash |= 0;
    }
    const norm1 = ((Math.abs(hash) % 1000) / 1000 - 0.5) * 0.0018;
    const norm2 = ((Math.abs(Math.floor(hash / 1000)) % 1000) / 1000 - 0.5) * 0.0022;
    return {
      lat: Number((baseLat + norm1).toFixed(6)),
      lng: Number((baseLng + norm2).toFixed(6))
    };
  }

  // 2. 매물 객체/문자열에서 아파트명, 동 번호, 전체 주소를 추출
  function parsePropertyLocation(prop = {}) {
    const rawText = [
      prop.complexName,
      prop.apartmentName,
      prop.aptName,
      prop.title,
      prop.name,
      prop.address,
      prop.location,
      prop.roadAddress,
      prop.jibunAddress,
      prop.dong,
      prop.dongHo,
      prop.floor
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    // 아파트/단지명 추출 및 정규화
    let complexName = '';
    for (const [alias, standard] of Object.entries(COMPLEX_ALIASES)) {
      if (rawText.includes(alias)) {
        complexName = standard;
        break;
      }
    }

    if (!complexName) {
      const aptMatch = rawText.match(/([가-힣A-Za-z0-9·\s]+?(?:아파트|오피스텔|주상복합|빌라|상가))/);
      if (aptMatch) {
        complexName = aptMatch[1].trim();
      }
    }

    // 동 번호 추출 (예: "114동", "108동", "101동", "1602동" -> "114동")
    let dong = '';
    const dongSource = `${prop.dong || ''} ${prop.dongHo || ''} ${prop.floor || ''} ${prop.title || ''} ${prop.location || ''} ${prop.address || ''}`;
    const dongMatch = dongSource.match(/(?:제\s*)?(\d{1,4})\s*동(?![가-힣])/);
    if (dongMatch) {
      dong = `${dongMatch[1]}동`;
    }

    const fullAddress = (prop.location || prop.address || prop.roadAddress || prop.jibunAddress || prop.title || '').trim();

    return {
      complexName,
      dong,
      fullAddress,
      rawText,
      lookupKey: `${complexName}__${dong}__${fullAddress}`
    };
  }

  // 3. Kakao Geocoder(존재 시) -> 108동 앵커 상대 보정 -> 단지/동 테이블 -> 결정적 좌표 순 산출
  async function resolveCoordinates(prop = {}, options = {}) {
    const parsed = parsePropertyLocation(prop);
    const customCoords = loadCustomCoords();
    const existingBadges = options.existingBadges || [];

    // [최우선 0순위]: 관리자가 '지도에 체크' 또는 '편집이동'으로 수동 고정한 좌표가 있다면 100% 최우선 반환
    if (prop.id && customCoords[prop.id] && Number.isFinite(Number(customCoords[prop.id].lat)) && Number.isFinite(Number(customCoords[prop.id].lng))) {
      return {
        lat: Number(customCoords[prop.id].lat),
        lng: Number(customCoords[prop.id].lng),
        parsed,
        source: 'manual_pinned'
      };
    }

    // [특수 보정 1]: 도안수목토아파트 114동인 경우 -> 도안아이파크 상단 이탈 원천 차단 및 도안수목토 114동 실제 건물 위치에 100% 절대 고정
    if (parsed.complexName === '도안수목토아파트' && parsed.dong === '114동') {
      const fixed114 = { lat: 36.32010, lng: 127.34440 }; // 도안수목토 114동 카카오맵 건물 풋프린트 실측 좌표
      saveCustomCoord(parsed.lookupKey, fixed114);
      return {
        lat: fixed114.lat,
        lng: fixed114.lng,
        parsed,
        source: 'sumokto_114dong_fixed_footprint'
      };
    }

    // [특수 보정 2]: 도안수목토아파트 108동인 경우 -> 도안수목토 단지 내 108동 실측 좌표 고정
    if (parsed.complexName === '도안수목토아파트' && parsed.dong === '108동') {
      const fixed108 = { lat: 36.32040, lng: 127.34610 };
      registerDongAnchor('108동', fixed108.lat, fixed108.lng, parsed.complexName);
      return {
        lat: fixed108.lat,
        lng: fixed108.lng,
        parsed,
        source: 'sumokto_108dong_fixed_footprint'
      };
    }

    // 단지 + 동 정확 매칭이 가능하면 최우선 건물 실측 좌표 반환
    const complexInfo = parsed.complexName ? COMPLEX_ANCHORS[parsed.complexName] : null;
    if (complexInfo && parsed.dong && complexInfo.dongs && complexInfo.dongs[parsed.dong]) {
      const dongCoord = complexInfo.dongs[parsed.dong];
      if (parsed.dong === '108동') {
        registerDongAnchor('108동', dongCoord.lat, dongCoord.lng, parsed.complexName);
      }
      const adjusted = adjustOverlapWith30mStep(dongCoord.lat, dongCoord.lng, existingBadges, 30);
      return {
        lat: adjusted.lat,
        lng: adjusted.lng,
        parsed,
        source: 'complex_dong_table'
      };
    }

    // 이미 유효한 위경도가 명시된 경우 그대로 반환 (단, 도안수목토 매물이 도안아이파크 상단 lat > 36.3215로 잘못 지정된 경우는 실측 보정)
    const existingLat = Number(prop.lat ?? prop.latitude);
    const existingLng = Number(prop.lng ?? prop.longitude);
    const isDefaultBase = (existingLat && existingLng && Math.abs(existingLat - 36.3204) < 0.0001 && Math.abs(existingLng - 127.3442) < 0.0001);

    if (!isDefaultBase && Number.isFinite(existingLat) && Number.isFinite(existingLng) && existingLat !== 0 && existingLng !== 0) {
      if (parsed.complexName === '도안수목토아파트' && existingLat > 36.3215) {
        // 도안수목토인데 도안아이파크 상단으로 치우친 경우 중심 기준 보정
        const corrected = complexInfo?.center || { lat: 36.3204, lng: 127.3442 };
        return { lat: corrected.lat, lng: corrected.lng, parsed, source: 'sumokto_clamped_bounds' };
      }
      if (parsed.dong === '108동') {
        registerDongAnchor('108동', existingLat, existingLng, parsed.complexName || '도안수목토아파트');
      }
      return { lat: existingLat, lng: existingLng, parsed, source: 'explicit' };
    }

    // 로컬 캐시 확인
    if (parsed.lookupKey && customCoords[parsed.lookupKey]) {
      const cached = customCoords[parsed.lookupKey];
      if (parsed.complexName === '도안수목토아파트' && cached.lat > 36.3215) {
        // 오염된 캐시 배제
      } else {
        return {
          ...cached,
          parsed,
          source: 'local_cache'
        };
      }
    }

    // 브라우저에 Kakao Maps Geocoder가 로드되어 있다면 주소/단지명 지오코딩 시도
    const queryAddr = parsed.fullAddress || `${parsed.complexName} ${parsed.dong}`.trim();
    if (window.kakao && window.kakao.maps && window.kakao.maps.services && queryAddr) {
      const geocoded = await new Promise((resolve) => {
        try {
          const geocoder = new window.kakao.maps.services.Geocoder();
          let cleanAddr = queryAddr.replace(/\(.*?\)/g, '').trim();
          const roadMatch = cleanAddr.match(/([가-힣\s]+[시|군|구]\s+[가-힣\s]+[읍|면|동|로|길]\s*[\d\-]+(?:\s*번지)?)/);
          const searchTarget = roadMatch ? roadMatch[1] : cleanAddr;

          geocoder.addressSearch(searchTarget, (result, status) => {
            if (status === window.kakao.maps.services.Status.OK && result && result[0]) {
              let lat = Number(result[0].y);
              let lng = Number(result[0].x);
              // 동 번호가 있으면 단지 중심 기준 미세 동 오프셋 적용
              if (parsed.dong) {
                const off = deterministicOffset(`${parsed.complexName}_${parsed.dong}`, lat, lng);
                lat = off.lat;
                lng = off.lng;
              }
              resolve({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
              return;
            }
            resolve(null);
          });
        } catch (_) {
          resolve(null);
        }
      });

      if (geocoded) {
        const adjusted = adjustOverlapWith30mStep(geocoded.lat, geocoded.lng, existingBadges, 30);
        saveCustomCoord(parsed.lookupKey, adjusted);
        return { ...adjusted, parsed, source: 'kakao_geocoder' };
      }
    }

    // 단지만 매칭되고 동이 다른 경우 단지 중심 + 동 해시 보정
    if (complexInfo && complexInfo.center) {
      const base = parsed.dong
        ? deterministicOffset(`${parsed.complexName}_${parsed.dong}`, complexInfo.center.lat, complexInfo.center.lng)
        : complexInfo.center;
      const adjusted = adjustOverlapWith30mStep(base.lat, base.lng, existingBadges, 30);
      saveCustomCoord(parsed.lookupKey, adjusted);
      return { ...adjusted, parsed, source: 'complex_center_offset' };
    }

    // 최종 폴백: 주소/제목 기반 결정적 좌표
    const fallback = deterministicOffset(parsed.rawText);
    const adjusted = adjustOverlapWith30mStep(fallback.lat, fallback.lng, existingBadges, 30);
    saveCustomCoord(parsed.lookupKey, adjusted);
    return { ...adjusted, parsed, source: 'deterministic_fallback' };
  }

  // 4. 매물 배열 전체에 좌표를 주입하고 지도/배지 렌더러와 동기화
  async function enrichAndPositionBadges(properties = [], options = {}) {
    const list = Array.isArray(properties) ? properties : [];
    const enriched = [];

    // 1단계: 108동 앵커가 있는지 먼저 스캔하여 앵커 등록
    for (const item of list) {
      const parsed = parsePropertyLocation(item);
      if (parsed.dong === '108동' && parsed.complexName === '도안수목토아파트') {
        registerDongAnchor('108동', 36.32040, 127.34610, '도안수목토아파트');
      }
    }

    // 2단계: 전체 매물 좌표 순차 산출 및 30m 반경 겹침 방지 적용
    for (const item of list) {
      const resolved = await resolveCoordinates(item, { existingBadges: enriched });
      enriched.push({
        ...item,
        lat: resolved.lat,
        lng: resolved.lng,
        _geoParsed: resolved.parsed,
        _geoSource: resolved.source
      });
    }

    // 기존 앱의 지도 배지/마커 갱신 함수가 있다면 자동 호출
    const rerenderFn =
      options.onRerender ||
      window.renderMapBadges ||
      window.updateMapMarkers ||
      (window.UI && typeof window.UI.renderMapBadges === 'function' ? window.UI.renderMapBadges.bind(window.UI) : null) ||
      (window.MapView && typeof window.MapView.renderBadges === 'function' ? window.MapView.renderBadges.bind(window.MapView) : null);

    if (typeof rerenderFn === 'function') {
      rerenderFn(enriched);
    }

    return enriched;
  }

  // 5. 신규 매물 등록/저장/데이터 갱신 훅 자동 연결
  function installAutoHooks() {
    document.addEventListener('click', async (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const label = (btn.textContent || '').trim();
      if (label.includes('매물 저장') || label.includes('지도로 매물 보기')) {
        const candidates =
          window.properties ||
          window.allProperties ||
          (window.AppState && window.AppState.properties) ||
          (window.PropertyManager && typeof window.PropertyManager.getAll === 'function' ? window.PropertyManager.getAll() : null) ||
          null;
        if (Array.isArray(candidates) && candidates.length > 0) {
          const updated = await enrichAndPositionBadges(candidates);
          if (Array.isArray(window.properties)) window.properties = updated;
          if (Array.isArray(window.allProperties)) window.allProperties = updated;
        }
      }
    }, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', installAutoHooks);
  } else {
    installAutoHooks();
  }

  return {
    parsePropertyLocation,
    resolveCoordinates,
    enrichAndPositionBadges,
    scanNearbyWithinMeters,
    adjustOverlapWith30mStep,
    haversineDistanceMeters,
    registerDongAnchor,
    getDongAnchor,
    get114DongFrom108DongAnchor,
    cleanCorruptedCache,
    loadCustomCoords,
    saveCustomCoord,
    COMPLEX_ANCHORS,
    COMPLEX_ALIASES
  };
})();

// 브라우저 전역 노출
if (typeof window !== 'undefined') {
  window.GeoBadgeResolver = GeoBadgeResolver;
}
