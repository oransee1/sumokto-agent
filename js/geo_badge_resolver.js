/**
 * [Self-Resolving Geo Badge Module]
 * Antigravity 없이 웹사이트 자체적으로 주소 / 아파트명 / 동 번호를 파싱해
 * 지도 좌표(위도·경도 또는 픽셀/지도 좌표)를 산출하고 배지 위치를 결정합니다.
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
        '108동': { lat: 36.32040, lng: 127.34610 },
        '109동': { lat: 36.31970, lng: 127.34550 },
        '110동': { lat: 36.31880, lng: 127.34540 },
        '111동': { lat: 36.32050, lng: 127.34510 },
        '112동': { lat: 36.31970, lng: 127.34490 },
        '113동': { lat: 36.31780, lng: 127.34460 },
        '114동': { lat: 36.31880, lng: 127.34440 }, // 114동 위치 보정 좌표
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

  // 문자열 해시 기반 미세 분산 좌표 생성(동 번호가 없거나 신규 동일 때 동일 주소는 항상 같은 위치에 고정)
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

    // 동 번호 추출 (예: "114동", "101동", "제114동", "1602동" -> "114동")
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

  // 3. Kakao Geocoder(존재 시) -> 커스텀 캐시 -> 단지/동 테이블 -> 결정적 좌표 순으로 좌표 산출
  async function resolveCoordinates(prop = {}) {
    const parsed = parsePropertyLocation(prop);
    const customCoords = loadCustomCoords();

    // 이미 유효한 위경도가 명시된 경우 그대로 반환 (단, 도안동 기본값 중심이 아니거나 상세 매칭이 필요한 경우 검토)
    const existingLat = Number(prop.lat ?? prop.latitude);
    const existingLng = Number(prop.lng ?? prop.longitude);
    const isDefaultBase = (existingLat && existingLng && Math.abs(existingLat - 36.3204) < 0.0001 && Math.abs(existingLng - 127.3442) < 0.0001);

    // 단지 + 동 정확 매칭이 가능하면 최우선 건물 실측 좌표 반환
    const complexInfo = parsed.complexName ? COMPLEX_ANCHORS[parsed.complexName] : null;
    if (complexInfo && parsed.dong && complexInfo.dongs && complexInfo.dongs[parsed.dong]) {
      return {
        ...complexInfo.dongs[parsed.dong],
        parsed,
        source: 'complex_dong_table'
      };
    }

    if (!isDefaultBase && Number.isFinite(existingLat) && Number.isFinite(existingLng) && existingLat !== 0 && existingLng !== 0) {
      return { lat: existingLat, lng: existingLng, parsed, source: 'explicit' };
    }

    // 로컬 캐시 확인
    if (parsed.lookupKey && customCoords[parsed.lookupKey]) {
      return {
        ...customCoords[parsed.lookupKey],
        parsed,
        source: 'local_cache'
      };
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
        saveCustomCoord(parsed.lookupKey, geocoded);
        return { ...geocoded, parsed, source: 'kakao_geocoder' };
      }
    }

    // 단지만 매칭되고 동이 다른 경우 단지 중심 + 동 해시 보정
    if (complexInfo && complexInfo.center) {
      const base = parsed.dong
        ? deterministicOffset(`${parsed.complexName}_${parsed.dong}`, complexInfo.center.lat, complexInfo.center.lng)
        : complexInfo.center;
      saveCustomCoord(parsed.lookupKey, base);
      return { ...base, parsed, source: 'complex_center_offset' };
    }

    // 최종 폴백: 주소/제목 기반 결정적 좌표(항상 동일 위치 유지)
    const fallback = deterministicOffset(parsed.rawText);
    saveCustomCoord(parsed.lookupKey, fallback);
    return { ...fallback, parsed, source: 'deterministic_fallback' };
  }

  // 4. 매물 배열 전체에 좌표를 주입하고 지도/배지 렌더러와 동기화
  async function enrichAndPositionBadges(properties = [], options = {}) {
    const list = Array.isArray(properties) ? properties : [];
    const enriched = [];

    for (const item of list) {
      const resolved = await resolveCoordinates(item);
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
    // 저장 버튼이나 폼 제출 시 신규 매물 좌표 자동 부여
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
    COMPLEX_ANCHORS,
    COMPLEX_ALIASES
  };
})();

// 브라우저 전역 노출
if (typeof window !== 'undefined') {
  window.GeoBadgeResolver = GeoBadgeResolver;
}
