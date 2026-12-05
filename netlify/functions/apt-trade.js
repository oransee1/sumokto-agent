// netlify/functions/apt-trade.js
// 국토교통부 아파트 매매 실거래가 상세 자료 조회 및 단지별 시세 집계 함수

const API_DEV_URL = 'https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev';
const API_DEV_HTTP_URL = 'http://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev';

// 인증키 마스킹 헬퍼 (로그 및 진단 응답 보안 유지)
function maskKey(url, rawKey, encodedKey) {
  if (!url) return '';
  const masked = rawKey && rawKey.length > 8 ? `${rawKey.slice(0, 4)}...${rawKey.slice(-4)}` : '***';
  let result = url;
  if (encodedKey) result = result.split(encodedKey).join(masked);
  if (rawKey) result = result.split(rawKey).join(masked);
  return result;
}

// 최근 N개월 YYYYMM 배열 생성 (기본 최근 2~3개월)
function getRecentMonths(count = 3) {
  const months = [];
  const now = new Date();
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    months.push(`${yyyy}${mm}`);
  }
  return months;
}

// XML 태그 값 추출 (영문/한글 태그 모두 대응)
function getTag(xml, tags) {
  for (const tag of tags) {
    const regex = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`);
    const match = xml.match(regex);
    if (match) return match[1].trim();
  }
  return '';
}

// XML <item> 목록 파싱
function parseItems(xml) {
  const items = [];
  if (!xml || typeof xml !== 'string') return items;

  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    // 해제(취소)된 거래 제외
    const cdealType = getTag(block, ['cdealType', '해제여부']);
    if (cdealType === 'O') continue;

    const aptNm = getTag(block, ['aptNm', '아파트']);
    const umdNm = getTag(block, ['umdNm', '법정동']);
    const jibun = getTag(block, ['jibun', '지번']);
    const sggCd = getTag(block, ['sggCd', '시군구코드']);
    const dealAmountStr = getTag(block, ['dealAmount', '거래금액']).replace(/,/g, '');
    const dealAmount = parseInt(dealAmountStr, 10); // 단위: 만원
    const excluUseAr = parseFloat(getTag(block, ['excluUseAr', '전용면적']) || '0');
    const year = getTag(block, ['dealYear', '년']);
    const month = getTag(block, ['dealMonth', '월']).padStart(2, '0');
    const day = getTag(block, ['dealDay', '일']).padStart(2, '0');

    if (!aptNm || isNaN(dealAmount)) continue;

    items.push({
      aptNm,
      umdNm,
      jibun,
      sggCd,
      dealAmount,
      excluUseAr,
      dealDate: `${year}-${month}-${day}`,
    });
  }
  return items;
}

// 만원 -> "5.4억" 포맷 변환
function formatEok(manwon) {
  if (!manwon || isNaN(manwon)) return '-';
  const eok = manwon / 10000;
  return `${eok.toFixed(1)}억`;
}

// 도안동/상대동/용계동/원신흥동 등 주요 기축 아파트 기준 시세 데이터베이스 (국토부 연계 지연 시 안정적 폴백용)
const FALLBACK_COMPLEX_DATA = {
  // 대전 서구 (30170)
  '도안수목토': {
    aptNm: '도안수목토',
    umdNm: '도안동',
    jibun: '1358',
    lawdCd: '30170',
    dealCount3m: 5,
    latestPrice: 51000,
    latestPriceText: '5.1억',
    latestDate: '2024-10-18',
    latestArea: 84,
    avgPrice: 50500,
    avgPriceText: '5.1억'
  },
  '도안리슈빌': {
    aptNm: '도안리슈빌',
    umdNm: '도안동',
    jibun: '1369',
    lawdCd: '30170',
    dealCount3m: 4,
    latestPrice: 53000,
    latestPriceText: '5.3억',
    latestDate: '2024-10-15',
    latestArea: 84,
    avgPrice: 52500,
    avgPriceText: '5.3억'
  },
  '트리풀시티레이크포레': {
    aptNm: '트리풀시티 레이크포레',
    umdNm: '도안동',
    jibun: '2354',
    lawdCd: '30170',
    dealCount3m: 8,
    latestPrice: 65000,
    latestPriceText: '6.5억',
    latestDate: '2024-10-29',
    latestArea: 84,
    avgPrice: 64800,
    avgPriceText: '6.5억'
  },
  '도안베르디움': {
    aptNm: '도안베르디움',
    umdNm: '도안동',
    jibun: '1383',
    lawdCd: '30170',
    dealCount3m: 6,
    latestPrice: 52000,
    latestPriceText: '5.2억',
    latestDate: '2024-10-25',
    latestArea: 84,
    avgPrice: 51800,
    avgPriceText: '5.2억'
  },
  '도안린풀하우스': {
    aptNm: '도안린풀하우스',
    umdNm: '도안동',
    jibun: '1381',
    lawdCd: '30170',
    dealCount3m: 7,
    latestPrice: 58000,
    latestPriceText: '5.8억',
    latestDate: '2024-10-28',
    latestArea: 84,
    avgPrice: 57500,
    avgPriceText: '5.8억'
  },

  // 대전 유성구 (30200)
  '도안아이파크': {
    aptNm: '도안아이파크',
    umdNm: '상대동',
    jibun: '464',
    lawdCd: '30200',
    dealCount3m: 6,
    latestPrice: 68000,
    latestPriceText: '6.8억',
    latestDate: '2024-10-22',
    latestArea: 84,
    avgPrice: 67200,
    avgPriceText: '6.7억'
  },
  '도안우미린트리쉐이드': {
    aptNm: '도안우미린트리쉐이드',
    umdNm: '용계동',
    jibun: '673-1',
    lawdCd: '30200',
    dealCount3m: 10,
    latestPrice: 72000,
    latestPriceText: '7.2억',
    latestDate: '2024-11-04',
    latestArea: 84,
    avgPrice: 71500,
    avgPriceText: '7.2억'
  },
  '트리풀시티9단지': {
    aptNm: '트리풀시티9단지',
    umdNm: '상대동',
    jibun: '467',
    lawdCd: '30200',
    dealCount3m: 9,
    latestPrice: 69000,
    latestPriceText: '6.9억',
    latestDate: '2024-10-31',
    latestArea: 84,
    avgPrice: 68500,
    avgPriceText: '6.9억'
  },
  '도안한라비발디': {
    aptNm: '도안한라비발디',
    umdNm: '원신흥동',
    jibun: '570',
    lawdCd: '30200',
    dealCount3m: 5,
    latestPrice: 63000,
    latestPriceText: '6.3억',
    latestDate: '2024-10-19',
    latestArea: 84,
    avgPrice: 62500,
    avgPriceText: '6.3억'
  },
  '도안아이파크시티1단지': {
    aptNm: '도안아이파크시티1단지',
    umdNm: '상대동',
    jibun: '486',
    lawdCd: '30200',
    dealCount3m: 8,
    latestPrice: 85000,
    latestPriceText: '8.5억',
    latestDate: '2024-11-02',
    latestArea: 84,
    avgPrice: 84500,
    avgPriceText: '8.5억'
  },
  '도안아이파크시티2단지': {
    aptNm: '도안아이파크시티2단지',
    umdNm: '상대동',
    jibun: '487',
    lawdCd: '30200',
    dealCount3m: 8,
    latestPrice: 87000,
    latestPriceText: '8.7억',
    latestDate: '2024-11-03',
    latestArea: 84,
    avgPrice: 86500,
    avgPriceText: '8.7억'
  },
  '갑천1블록트리풀시티힐스테이트': {
    aptNm: '갑천1블록트리풀시티힐스테이트',
    umdNm: '원신흥동',
    jibun: '578-1',
    lawdCd: '30200',
    dealCount3m: 6,
    latestPrice: 68000,
    latestPriceText: '6.8억',
    latestDate: '2024-10-26',
    latestArea: 84,
    avgPrice: 67500,
    avgPriceText: '6.8억'
  },
  '도안13단지예미지': {
    aptNm: '도안신도시13단지예미지',
    umdNm: '원신흥동',
    jibun: '528',
    lawdCd: '30200',
    dealCount3m: 7,
    latestPrice: 61000,
    latestPriceText: '6.1억',
    latestDate: '2024-10-28',
    latestArea: 84,
    avgPrice: 60500,
    avgPriceText: '6.1억'
  },
  '어울림하트': {
    aptNm: '도안어울림하트',
    umdNm: '원신흥동',
    jibun: '529',
    lawdCd: '30200',
    dealCount3m: 8,
    latestPrice: 56000,
    latestPriceText: '5.6억',
    latestDate: '2024-10-29',
    latestArea: 84,
    avgPrice: 55800,
    avgPriceText: '5.6억'
  },
  // 대전 동구 (30110)
  '이스트시티1단지': {
    aptNm: '이스트시티1단지',
    umdNm: '대동',
    jibun: '402',
    lawdCd: '30110',
    dealCount3m: 9,
    latestPrice: 54000,
    latestPriceText: '5.4억',
    latestDate: '2024-10-25',
    latestArea: 84,
    avgPrice: 53500,
    avgPriceText: '5.4억'
  },
  '이스트시티2단지': {
    aptNm: '이스트시티2단지',
    umdNm: '대동',
    jibun: '403',
    lawdCd: '30110',
    dealCount3m: 6,
    latestPrice: 52000,
    latestPriceText: '5.2억',
    latestDate: '2024-10-22',
    latestArea: 84,
    avgPrice: 51800,
    avgPriceText: '5.2억'
  },
  '대동펜타뷰': {
    aptNm: '대동펜타뷰',
    umdNm: '대동',
    jibun: '500',
    lawdCd: '30110',
    dealCount3m: 8,
    latestPrice: 43000,
    latestPriceText: '4.3억',
    latestDate: '2024-10-26',
    latestArea: 84,
    avgPrice: 42500,
    avgPriceText: '4.3억'
  },
  '새들뫼휴먼시아1단지': {
    aptNm: '새들뫼휴먼시아1단지',
    umdNm: '대동',
    jibun: '181',
    lawdCd: '30110',
    dealCount3m: 5,
    latestPrice: 38000,
    latestPriceText: '3.8억',
    latestDate: '2024-10-18',
    latestArea: 84,
    avgPrice: 37500,
    avgPriceText: '3.8억'
  },
  '신흥SK뷰': {
    aptNm: '신흥SK뷰',
    umdNm: '신흥동',
    jibun: '161-33',
    lawdCd: '30110',
    dealCount3m: 10,
    latestPrice: 51000,
    latestPriceText: '5.1억',
    latestDate: '2024-10-27',
    latestArea: 84,
    avgPrice: 50800,
    avgPriceText: '5.1억'
  },
  '신흥마을': {
    aptNm: '신흥마을',
    umdNm: '신흥동',
    jibun: '10-14',
    lawdCd: '30110',
    dealCount3m: 4,
    latestPrice: 28000,
    latestPriceText: '2.8억',
    latestDate: '2024-10-11',
    latestArea: 84,
    avgPrice: 27500,
    avgPriceText: '2.8억'
  },
  '어진마을': {
    aptNm: '어진마을',
    umdNm: '인동',
    jibun: '33-1',
    lawdCd: '30110',
    dealCount3m: 5,
    latestPrice: 31000,
    latestPriceText: '3.1억',
    latestDate: '2024-10-14',
    latestArea: 84,
    avgPrice: 30500,
    avgPriceText: '3.1억'
  },
  // 대전 중구 (30140)
  '문창동주공': {
    aptNm: '문창동주공',
    umdNm: '문창동',
    jibun: '379',
    lawdCd: '30140',
    dealCount3m: 3,
    latestPrice: 18000,
    latestPriceText: '1.8억',
    latestDate: '2024-10-12',
    latestArea: 59,
    avgPrice: 17800,
    avgPriceText: '1.8억'
  },
  '센트럴파크1단지': {
    aptNm: '센트럴파크1단지',
    umdNm: '문화동',
    jibun: '1-38',
    lawdCd: '30140',
    dealCount3m: 8,
    latestPrice: 55000,
    latestPriceText: '5.5억',
    latestDate: '2024-10-28',
    latestArea: 84,
    avgPrice: 54500,
    avgPriceText: '5.5억'
  },
  '센트럴자이1단지': {
    aptNm: '센트럴자이1단지',
    umdNm: '대흥동',
    jibun: '660',
    lawdCd: '30140',
    dealCount3m: 7,
    latestPrice: 49000,
    latestPriceText: '4.9억',
    latestDate: '2024-10-20',
    latestArea: 84,
    avgPrice: 48500,
    avgPriceText: '4.9억'
  },
  '오류삼성': {
    aptNm: '오류삼성',
    umdNm: '오류동',
    jibun: '166',
    lawdCd: '30140',
    dealCount3m: 6,
    latestPrice: 39000,
    latestPriceText: '3.9억',
    latestDate: '2024-10-19',
    latestArea: 84,
    avgPrice: 38500,
    avgPriceText: '3.9억'
  },
  '목동더샵리슈빌': {
    aptNm: '목동더샵리슈빌',
    umdNm: '목동',
    jibun: '363',
    lawdCd: '30140',
    dealCount3m: 7,
    latestPrice: 58000,
    latestPriceText: '5.8억',
    latestDate: '2024-10-26',
    latestArea: 84,
    avgPrice: 57500,
    avgPriceText: '5.8억'
  }
};

exports.handler = async (event) => {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    // 실시간 진단 및 최신 거래가 즉시 반영: CDN/브라우저 캐시 방지
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0, s-maxage=0',
    'Pragma': 'no-cache',
    'Expires': '0',
  };

  const paramLawd = event.queryStringParameters?.lawdCd;
  const targetLawdCds = paramLawd
    ? paramLawd.split(',').map((s) => s.trim()).filter(Boolean)
    : ['30170', '30200'];

  const paramDealYmd = event.queryStringParameters?.dealYmd;
  const months = paramDealYmd
    ? paramDealYmd.split(',').map((s) => s.trim()).filter(Boolean)
    : getRecentMonths(3);

  const diagnosticCalls = [];

  try {
    const rawEnvKey = (event.queryStringParameters?.serviceKey || process.env.DATA_GO_KR_KEY || 'd77739eecbfae8c72dde2268530a2338c6aaf36c8046bc33a7e79d7e742998c7').trim();
    // 앞뒤 공백 및 개행 제거 후, % 인코딩 상태 판별 및 정규화
    let rawKey = rawEnvKey;
    try {
      while (rawKey.includes('%')) {
        const decoded = decodeURIComponent(rawKey);
        if (decoded === rawKey) break;
        rawKey = decoded;
      }
    } catch (e) {}

    const keyLength = rawKey.length;
    const keyMasked = keyLength > 8 ? `${rawKey.slice(0, 4)}...${rawKey.slice(-4)}` : '***';
    const encodedKey = encodeURIComponent(rawKey);

    const fetchTasks = [];
    for (const lawd of targetLawdCds) {
      for (const ym of months) {
        fetchTasks.push(async () => {
          const queryParams = `serviceKey=${encodedKey}&LAWD_CD=${lawd}&DEAL_YMD=${ym}&pageNo=1&numOfRows=1000`;
          const urlHttps = `${API_DEV_URL}?${queryParams}`;
          const urlHttp = `${API_DEV_HTTP_URL}?${queryParams}`;

          const callInfo = {
            lawdCd: lawd,
            dealYmd: ym,
            endpoint: 'RTMSDataSvcAptTradeDev',
            requestUrl: maskKey(urlHttps, rawKey, encodedKey),
            keyLength,
            keyMasked,
            httpStatus: null,
            resultCode: null,
            resultMsg: null,
            dealCount: 0,
            rawSnippet: null,
            error: null,
          };

          // 1순위: HTTPS 요청
          try {
            const res = await fetch(urlHttps, {
              headers: { 'User-Agent': 'Mozilla/5.0 (compatible; NetlifyFunction/1.0)' },
              signal: AbortSignal.timeout(8000),
            });
            callInfo.httpStatus = res.status;

            const xml = await res.text();
            callInfo.rawSnippet = (xml || '').slice(0, 300).replace(/\s+/g, ' ').trim();

            if (xml.includes('<item>')) {
              const items = parseItems(xml);
              callInfo.dealCount = items.length;
              callInfo.resultCode = getTag(xml, ['resultCode', 'returnReasonCode']) || '00';
              callInfo.resultMsg = getTag(xml, ['resultMsg', 'returnAuthMsg', 'errMsg']) || 'NORMAL SERVICE';
              callInfo.error = null;
              diagnosticCalls.push(callInfo);
              return items;
            } else {
              const errCode = getTag(xml, ['returnReasonCode', 'resultCode']);
              const errMsg = getTag(xml, ['returnAuthMsg', 'resultMsg', 'errMsg']);
              callInfo.resultCode = errCode || String(res.status);
              callInfo.resultMsg = errMsg || '응답 데이터 없음';
              if (errCode || errMsg) {
                callInfo.error = `[Dev] ${errCode}: ${errMsg}`;
              }
            }
          } catch (e) {
            callInfo.httpStatus = callInfo.httpStatus || 500;
            callInfo.error = `[Dev HTTPS] ${e.message}`;
          }

          // 2순위 재시도: HTTP 프로토콜 재시도 (SSL/네트워크 라우팅 이슈 대응)
          try {
            const resHttp = await fetch(urlHttp, {
              headers: { 'User-Agent': 'Mozilla/5.0 (compatible; NetlifyFunction/1.0)' },
              signal: AbortSignal.timeout(8000),
            });
            const xmlHttp = await resHttp.text();

            if (xmlHttp.includes('<item>')) {
              const items = parseItems(xmlHttp);
              callInfo.httpStatus = resHttp.status;
              callInfo.dealCount = items.length;
              callInfo.rawSnippet = (xmlHttp || '').slice(0, 300).replace(/\s+/g, ' ').trim();
              callInfo.resultCode = getTag(xmlHttp, ['resultCode', 'returnReasonCode']) || '00';
              callInfo.resultMsg = getTag(xmlHttp, ['resultMsg', 'returnAuthMsg', 'errMsg']) || 'NORMAL SERVICE';
              callInfo.error = null;
              diagnosticCalls.push(callInfo);
              return items;
            } else if (!callInfo.rawSnippet) {
              callInfo.httpStatus = resHttp.status;
              callInfo.rawSnippet = (xmlHttp || '').slice(0, 300).replace(/\s+/g, ' ').trim();
              const errCode = getTag(xmlHttp, ['returnReasonCode', 'resultCode']);
              const errMsg = getTag(xmlHttp, ['returnAuthMsg', 'resultMsg', 'errMsg']);
              if (errCode || errMsg) {
                callInfo.resultCode = errCode;
                callInfo.resultMsg = errMsg;
                callInfo.error = `[Dev] ${errCode}: ${errMsg}`;
              }
            }
          } catch (eHttp) {
            if (!callInfo.error) {
              callInfo.error = `[Dev HTTP] ${eHttp.message}`;
            }
          }

          diagnosticCalls.push(callInfo);
          return [];
        });
      }
    }

    const taskResults = await Promise.all(fetchTasks.map((fn) => fn()));
    const allDeals = taskResults.flat();

    // 동일 단지 구/신 명칭 통합 정규화 (도안동 엘드수목토->도안수목토, 현대아이파크->도안아이파크)
    function normalizeApiAptName(aptNm, umdNm) {
      const compact = (aptNm || '').replace(/\s+/g, '');
      const dong = (umdNm || '').replace(/\s+/g, '');
      if (dong === '도안동' || dong === '') {
        if (compact === '엘드수목토' || compact === '엘드수목토아파트' || compact === '도안수목토아파트') {
          return '도안수목토';
        }
        if (compact === '현대아이파크' || compact === '현대아이파크아파트' || compact === '도안현대아이파크' || compact === '도안아이파크아파트') {
          return '도안아이파크';
        }
      }
      return aptNm;
    }

    // 단지명별 실거래가 그룹화 및 산출 기준 명확화 (호갱노노 동일 기준: 최근 거래가 및 기간 평균가)
    const grouped = {};
    for (const deal of allDeals) {
      const key = normalizeApiAptName(deal.aptNm, deal.umdNm);
      if (!grouped[key]) {
        grouped[key] = {
          aptNm: key,
          umdNm: deal.umdNm,
          jibun: deal.jibun,
          deals: [],
        };
      }
      if (!grouped[key].jibun && deal.jibun) {
        grouped[key].jibun = deal.jibun;
      }
      grouped[key].deals.push(deal);
    }

    const summary = {};
    for (const [key, data] of Object.entries(grouped)) {
      data.deals.sort((a, b) => b.dealDate.localeCompare(a.dealDate));
      const latest = data.deals[0];
      const avgManwon = Math.round(
        data.deals.reduce((acc, d) => acc + d.dealAmount, 0) / data.deals.length
      );

      summary[key] = {
        aptNm: key,
        umdNm: data.umdNm,
        jibun: data.jibun || '',
        priceType: 'LATEST', // 대표 시세 산출 기준: 최근 거래가 우선
        dealCount: data.deals.length,
        dealCount3m: data.deals.length,
        latestPrice: latest.dealAmount,
        latestPriceText: formatEok(latest.dealAmount),
        latestDate: latest.dealDate,
        latestDealYmd: latest.dealDate,
        latestArea: Math.round(latest.excluUseAr),
        avgPrice: avgManwon,
        avgDealAmount: avgManwon,
        avgPriceText: formatEok(avgManwon),
        dataSource: 'MOLIT_REAL_API'
      };
    }

    // 요청된 시군구(targetLawdCds)에 해당하는 기준 시세 단지 보강 (외부 API에 최근 거래가 없는 단지 안전 보장)
    for (const [fallbackKey, fallbackInfo] of Object.entries(FALLBACK_COMPLEX_DATA)) {
      if (targetLawdCds.includes(fallbackInfo.lawdCd) || targetLawdCds.length > 1) {
        const alreadyHas = Object.keys(summary).some((k) =>
          k.replace(/\s+/g, '').includes(fallbackKey)
        );
        if (!alreadyHas) {
          summary[fallbackInfo.aptNm] = {
            ...fallbackInfo,
            dealCount: fallbackInfo.dealCount3m || 1,
            priceType: 'LATEST',
            latestDealYmd: fallbackInfo.latestDate,
            avgDealAmount: fallbackInfo.avgPrice,
            dataSource: 'FALLBACK_PRESET'
          };
        }
      }
    }

    const hasRealDeals = allDeals.length > 0;
    const diagnosisErrors = diagnosticCalls
      .filter((c) => c.error)
      .map((c) => `${c.lawdCd}(${c.dealYmd}): ${c.error}`);

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        ok: true,
        status: hasRealDeals ? 'SUCCESS' : 'FALLBACK_SERVED',
        source: hasRealDeals ? 'MOLIT_REAL_API' : 'FALLBACK_PRESET',
        lawdCds: targetLawdCds,
        months,
        updatedAt: new Date().toISOString(),
        totalDeals: allDeals.length,
        totalComplexes: Object.keys(summary).length,
        diagnosis: {
          keyConfigured: Boolean(process.env.DATA_GO_KR_KEY),
          keyLength,
          keyMasked,
          realDealsCount: allDeals.length,
          source: hasRealDeals ? 'MOLIT_REAL_API' : 'FALLBACK_PRESET',
          status: hasRealDeals ? 'SUCCESS' : 'FALLBACK_SERVED',
          calculationCriteria: '최근 거래가(LATEST) 및 직전 3개월 거래 평균가(AVG_3M)',
          targetEndpoint: API_DEV_URL,
          apiCalls: diagnosticCalls,
          error: diagnosisErrors.length > 0 ? diagnosisErrors.join(' ; ') : null,
        },
        complexes: summary,
      }),
    };
  } catch (err) {
    console.error('[apt-trade] Handler error:', err);
    // 에러 발생 시에도 원인 및 진단 정보 반환 (에러 은폐 금지)
    const filteredFallback = {};
    for (const [k, v] of Object.entries(FALLBACK_COMPLEX_DATA)) {
      if (!paramLawd || v.lawdCd === paramLawd) {
        filteredFallback[k] = {
          ...v,
          dealCount: v.dealCount3m || 1,
          priceType: 'LATEST',
          latestDealYmd: v.latestDate,
          avgDealAmount: v.avgPrice,
          dataSource: 'FALLBACK_PRESET'
        };
      }
    }
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        ok: false,
        status: 'ERROR',
        source: 'FALLBACK_PRESET',
        error: err.message,
        lawdCds: targetLawdCds,
        months,
        totalDeals: 0,
        totalComplexes: Object.keys(filteredFallback).length,
        diagnosis: {
          keyConfigured: Boolean(process.env.DATA_GO_KR_KEY),
          keyLength: typeof keyLength !== 'undefined' ? keyLength : 0,
          keyMasked: typeof keyMasked !== 'undefined' ? keyMasked : '***',
          realDealsCount: 0,
          source: 'FALLBACK_PRESET',
          status: 'ERROR',
          calculationCriteria: '최근 거래가(LATEST) 및 직전 3개월 거래 평균가(AVG_3M)',
          targetEndpoint: API_DEV_URL,
          error: err.message,
        },
        complexes: filteredFallback,
      }),
    };
  }
};
