const API_URL =
  'https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev';

// 최근 N개월 YYYYMM 배열 생성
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
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    // 해제(취소)된 거래 제외
    const cdealType = getTag(block, ['cdealType', '해제여부']);
    if (cdealType === 'O') continue;

    const aptNm = getTag(block, ['aptNm', '아파트']);
    const umdNm = getTag(block, ['umdNm', '법정동']);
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
      dealAmount,
      excluUseAr,
      dealDate: `${year}-${month}-${day}`,
    });
  }
  return items;
}

// 만원 -> "4.8억" 포맷 변환
function formatEok(manwon) {
  if (!manwon) return '-';
  const eok = manwon / 10000;
  return `${eok.toFixed(1)}억`;
}

exports.handler = async (event) => {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=21600', // 6시간 캐시
  };

  try {
    const serviceKey = process.env.DATA_GO_KR_KEY;
    if (!serviceKey) {
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({ error: 'DATA_GO_KR_KEY 환경변수가 설정되지 않았습니다.' }),
      };
    }

    const lawdCd = event.queryStringParameters?.lawdCd || '30170'; // 기본: 대전 서구
    const months = getRecentMonths(3);

    const responses = await Promise.all(
      months.map(async (ym) => {
        const url = `${API_URL}?serviceKey=${encodeURIComponent(
          serviceKey
        )}&LAWD_CD=${lawdCd}&DEAL_YMD=${ym}&pageNo=1&numOfRows=1000`;
        const res = await fetch(url);
        const xml = await res.text();
        return parseItems(xml);
      })
    );

    const allDeals = responses.flat();

    // 단지명별 집계
    const grouped = {};
    for (const deal of allDeals) {
      const key = deal.aptNm;
      if (!grouped[key]) {
        grouped[key] = {
          aptNm: key,
          umdNm: deal.umdNm,
          deals: [],
        };
      }
      grouped[key].deals.push(deal);
    }

    const summary = {};
    for (const [key, data] of Object.entries(grouped)) {
      // 최신 거래일 순 정렬
      data.deals.sort((a, b) => b.dealDate.localeCompare(a.dealDate));
      const latest = data.deals[0];
      const avgManwon = Math.round(
        data.deals.reduce((acc, d) => acc + d.dealAmount, 0) / data.deals.length
      );

      summary[key] = {
        aptNm: key,
        umdNm: data.umdNm,
        dealCount3m: data.deals.length,
        latestPrice: latest.dealAmount,
        latestPriceText: formatEok(latest.dealAmount),
        latestDate: latest.dealDate,
        latestArea: Math.round(latest.excluUseAr),
        avgPrice: avgManwon,
        avgPriceText: formatEok(avgManwon),
      };
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        lawdCd,
        months,
        updatedAt: new Date().toISOString(),
        totalDeals: allDeals.length,
        complexes: summary,
      }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: '실거래가 조회 중 오류 발생', detail: err.message }),
    };
  }
};
