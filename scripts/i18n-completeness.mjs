import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const supportedLocales = [
  "be-BY",
  "de-DE",
  "en-GB",
  "en-US",
  "es-ES",
  "fr-FR",
  "hi-IN",
  "id-ID",
  "it-IT",
  "ja-JP",
  "ko-KR",
  "nb-NO",
  "nl-NL",
  "pl-PL",
  "pt-PT",
  "ru-RU",
  "tr-TR",
  "uk-UA",
  "zh-CN",
  "zh-TW",
];

/** Product names, chess notation, and technical identifiers may legitimately be unchanged. */
const untranslatedTechnicalTerm =
  /^(?:[A-Z][A-Za-z0-9.+-]*|[a-h][1-8](?:[a-h][1-8])?|O-O(?:-O)?|En Passant|Super GM|\?+|[0-9:./ -]+|\{\{[\w.]+\}\}|\{\{value\}\} s|\{\{minutes\}\} min|ChessRiddle Studio v\{\{version\}\})$/u;

/** Words a language shares with English, by locale and key: the right translation is the same. */
const sameAsEnglish = new Set([
  // The words a Coach voice speaks for a sign and for minutes of clock time.
  "de-DE:CoachVoice.Speech.Minus",
  "de-DE:CoachVoice.Speech.Plus",
  "fr-FR:CoachVoice.Speech.Plus",
  "fr-FR:CoachVoice.Speech.Minutes_one",
  "fr-FR:CoachVoice.Speech.Minutes_other",
  "id-ID:CoachVoice.Speech.Minus",
  "id-ID:CoachVoice.Speech.Plus",
  "nb-NO:CoachVoice.Speech.Minus",
  "nl-NL:CoachVoice.Speech.Plus",
  "pl-PL:CoachVoice.Speech.Minus",
  "pl-PL:CoachVoice.Speech.Plus",
]);

/**
 * Characters that belong only to Simplified Chinese: GB2312 characters outside Big5 that ICU
 * Simplified-Traditional converts, plus verified Big5-present simplified characters such as
 * 复, 网, 确, 于, 气, 惊, 扰 (excluding characters valid in Traditional Chinese like 后, 占, 了,
 * 干, 厘, 制, 志, 舍, 采, 云, 几, 范, 据, 准, 沉, 挽, 征).
 */
const simplifiedOnlyChars = new Set(
  "万与专业丛东丝丢两严丧个丰临为丽举么义乌乐乔习乡书买乱争于亏亘亚产亩亲亵亿仅从仑仓仪们价众优会伛伞伟传伤伥伦伧伪伫体佥侠" +
    "侣侥侦侧侨侩侪侬俣俦俨俩俪俭债倾偬偻偾偿傥傧储傩儿兑兖党兰关兴兹养兽冁内冈册写军农冯冲决况冻净凉减凑凛凤凫凭凯击凿刍刘则" +
    "刚创删别刭刹刽刿剀剂剐剑剥剧劝办务劢动励劲劳势勋匀匦匮区医华协单卖卢卤卧卫却厂厅历厉压厌厍厕厢厣厦厨厩厮县叁参双发变叙叠" +
    "叶号叹叽吓吕吗吣吨听启吴呐呒呓呕呖呗员呙呛呜咏咙咛咝咤响哑哒哓哔哕哗哙哜哝哟唛唠唢唤啧啬啭啮啸喷喽喾嗫嗳嘘嘤嘱噜嚣团园囱" +
    "围囵国图圆圣圹场坂坏块坚坛坜坝坞坟坠垄垅垆垒垦垩垫垭垲垴埘埙埚埯堑堕墙壮声壳壶处备复够头夹夺奁奂奋奖奥妆妇妈妩妪妫姗姹娄" +
    "娅娆娇娈娱娲娴婴婵婶媪嫒嫔嫱嬷孙学孪宁宝实宠审宪宫宽宾寝对寻导寿将尔尘尝尧尴尽层屉届属屡屦屿岁岂岖岗岘岙岚岛岭岽岿峄峡峤" +
    "峥峦崂崃崭嵘嵝巅巩巯币帅师帏帐帜带帧帮帱帻帼幂并广庄庆庐庑库应庙庞废廪开异弃弑张弥弪弯弹强归当录彦彻径徕忆忏忧忾怀态怂怃" +
    "怄怅怆怜总怼怿恋恒恳恶恸恹恺恻恼恽悦悫悬悭悯惊惧惨惩惫惬惭惮惯愠愤愦愿慑懑懒懔戆戋戏戗战戬户扑执扩扪扫扬扰抚抛抟抠抡抢护" +
    "报担拟拢拣拥拦拧拨择挂挚挛挝挞挟挠挡挢挣挤挥捞损捡换捣掳掴掷掸掺掼揽揿搀搁搂搅携摄摅摆摇摈摊撄撑撵撷撸撺擞攒敌敛数斋斓斩" +
    "断无旧时旷昙昼显晋晒晓晔晕晖暂暧术机杀杂权条来杨杩极构枞枢枣枥枧枨枪枫枭柜柠柽栀栅标栈栉栊栋栌栎栏树样栾桠桡桢档桤桥桦桧" +
    "桨桩梦检棂椁椟椠椤椭楼榄榇榈榉槛槟槠横樯樱橥橱橹橼檩欢欤欧歼殁殇残殒殓殚殡殴毁毂毕毙毡毵氇气氢氩氲汇汉汤汹沟没沣沤沥沦沧" +
    "沩沪泞泪泶泷泸泺泻泼泽泾洁洒浃浅浆浇浈浊测浍济浏浑浒浓浔涛涝涞涟涠涡涣涤润涧涨涩渊渌渍渎渐渑渔渖渗温湾湿溃溅溆滗滚滞滟滠" +
    "满滢滤滥滦滨滩漤潆潇潋潍潜潴澜濑濒灏灭灯灵灾灿炀炉炜炝点炼炽烁烂烃烛烟烦烧烨烩烫烬热焕焖焘爱爷牍牦牵牺犊状犷犸犹狈狞独狭" +
    "狮狯狰狱狲猃猎猕猡猪猫猬献獭玑玛玮环现玺珐珑珲琏琐琼瑶瑷璎瓒瓯电画畅畴疖疗疟疠疡疬疮疯疱疴痈痉痒痖痨痪痫瘅瘗瘘瘪瘫瘾瘿癞" +
    "癣癫皑皱皲盏盐监盖盗盘眍眦着睁睐睑瞒瞩矫矶矾矿砀码砖砗砚砜砺砻砾础硕硖硗确硷碍碛碜碱礴礼祢祯祷祸禀禄禅离秃秆种积称秽稆税" +
    "稣稳穑穷窃窍窑窜窝窥窦窭竖竞笃笋笔笕笺笼笾筚筛筝筹签简箦箧箨箩箪箫篑篓篮篱簖籁籴类籼粜粝粤粪粮糁糇紧絷纟纠纡红纣纤纥约级" +
    "纨纩纪纫纬纭纯纰纱纲纳纵纶纷纸纹纺纽纾线绀绁绂练组绅细织终绉绊绋绌绍绎经绐绑绒结绔绕绗绘给绚绛络绝绞统绠绡绢绣绥绦继绨绩" +
    "绪绫续绮绯绰绱绲绳维绵绶绷绸绺绻综绽绾绿缀缁缂缃缄缅缆缇缈缉缋缌缍缎缏缑缒缓缔缕编缗缘缙缚缛缜缝缟缠缡缢缣缤缥缦缧缨缩缪" +
    "缫缬缭缮缯缰缱缲缳缴缵罂网罗罚罢罴羁羟翘耢耧耸耻聂聋职聍联聩聪肃肠肤肮肾肿胀胁胆胜胧胨胪胫胶脉脍脏脐脑脓脔脚脱脶脸腭腻腽" +
    "腾膑膻舆舣舰舱舻艰艳艺节芈芗芜芦苁苇苈苋苌苍苎苏苹茎茏茑茔茕茧荆荐荚荛荜荞荟荠荡荣荤荥荦荧荨荩荪荫荬荭荮药莅莱莲莳莴莶获" +
    "莸莹莺莼萝萤营萦萧萨葱蒇蒉蒋蒌蓝蓟蓠蓣蓥蓦蔷蔹蔺蔼蕲蕴薮藓蘖虏虑虚虬虮虽虾虿蚀蚁蚂蚕蚬蛊蛎蛏蛮蛰蛱蛲蛳蛴蜕蜗蜡蝇蝈蝉蝼蝾" +
    "螨衅衔补衬衮袄袅袜袭装裆裢裣裤裥褛褴见观规觅视觇览觉觊觋觌觎觏觐觑觞触觯誉誊讠计订讣认讥讦讧讨让讪讫训议讯记讲讳讴讵讶讷" +
    "许讹论讼讽设访诀证诂诃评诅识诈诉诊诋诌词诎诏译诒诓诔试诖诗诘诙诚诛诜话诞诟诠诡询诣诤该详诧诨诩诫诬语诮误诰诱诲诳说诵诶请" +
    "诸诹诺读诼诽课诿谀谁谂调谄谅谆谇谈谊谋谌谍谎谏谐谑谒谓谔谕谖谗谘谙谚谛谜谝谟谠谡谢谣谤谥谦谧谨谩谪谫谬谭谮谯谰谱谲谳谴谵" +
    "谶贝贞负贡财责贤败账货质贩贪贫贬购贮贯贰贱贲贳贴贵贶贷贸费贺贻贼贽贾贿赀赁赂赃资赅赆赇赈赉赊赋赌赍赎赏赐赓赔赕赖赘赙赚赛" +
    "赜赝赞赠赡赢赣赵赶趋趱趸跃跄跞践跷跸跹跻踌踪踬踯蹑蹒蹰蹿躏躜躯车轧轨轩轫转轭轮软轰轱轲轳轴轵轶轷轸轹轺轻轼载轾轿辁辂较辄" +
    "辅辆辇辈辉辊辋辍辎辏辐辑输辔辕辖辗辘辙辚辞辩辫边辽达迁过迈运还这进远违连迟迩迳迹适选逊递逦逻遗遥邓邝邬邮邹邺邻郏郐郑郓郦" +
    "郧郸酝酱酽酾酿释鉴銮錾钅钆钇针钉钊钋钌钍钎钏钐钒钓钔钕钗钙钚钛钜钝钞钟钠钡钢钣钤钥钦钧钨钩钪钫钬钭钮钯钰钱钲钳钴钵钶钷钸" +
    "钹钺钻钼钽钾钿铀铁铂铃铄铅铆铈铉铊铋铌铍铎铐铑铒铕铖铗铘铙铛铜铝铞铟铠铡铢铣铤铥铧铨铩铪铫铬铭铮铯铰铱铲铳铴铵银铷铸铹铺" +
    "铼铽链铿销锁锂锃锄锅锆锇锈锉锊锋锌锍锎锏锐锑锒锓锔锕锖锗锘错锚锛锝锞锟锡锢锣锤锥锦锨锩锪锫锬锭键锯锰锱锲锴锵锶锷锸锹锺锻" +
    "锼锾锿镀镁镂镄镅镆镇镉镊镌镍镎镏镐镑镒镓镔镖镗镘镙镛镜镝镞镟镡镢镣镤镥镦镧镨镩镪镫镬镭镯镰镱镲镳镶长门闩闪闫闭问闯闰闱闲" +
    "闳间闵闶闷闸闹闺闻闼闽闾阀阁阂阃阄阅阆阈阉阊阋阌阍阎阏阐阑阒阔阕阖阗阙阚队阳阴阵阶际陆陇陈陉陕陧陨险随隐隶隽难雏雠雳雾霁" +
    "霭靓静靥鞑鞒鞯韦韧韩韪韫韬韵页顶顷顸项顺须顼顽顾顿颀颁颂颃预颅领颇颈颉颊颌颍颏颐频颓颔颖颗题颚颛颜额颞颟颠颡颢颤颥颦颧风" +
    "飑飒飓飕飘飙飚飞飨餍饣饥饧饨饩饪饫饬饭饮饯饰饱饲饴饵饶饷饺饼饽饿馀馁馄馅馆馇馈馊馋馍馏馐馑馒馓馔馕马驭驮驯驰驱驳驴驵驶驷" +
    "驸驹驺驻驼驽驾驿骀骁骂骄骅骆骇骈骊骋验骏骐骑骒骓骖骗骘骚骛骜骝骞骟骠骡骢骣骤骥骧髅髋髌鬓魇魉鱼鱿鲁鲂鲅鲆鲇鲈鲋鲍鲎鲐鲑鲒" +
    "鲔鲕鲚鲛鲜鲞鲟鲠鲡鲢鲣鲤鲥鲦鲧鲨鲩鲫鲭鲮鲰鲱鲲鲳鲴鲵鲶鲷鲸鲺鲻鲼鲽鳃鳄鳅鳆鳇鳊鳋鳌鳍鳎鳏鳐鳓鳔鳕鳖鳗鳘鳙鳜鳝鳞鳟鳢鸟鸠鸡" +
    "鸢鸣鸥鸦鸨鸩鸪鸫鸬鸭鸯鸱鸲鸳鸵鸶鸷鸸鸹鸺鸽鸾鸿鹁鹂鹃鹄鹅鹆鹇鹈鹉鹊鹋鹌鹎鹏鹑鹕鹗鹘鹚鹛鹜鹞鹣鹤鹦鹧鹨鹩鹪鹫鹬鹭鹰鹱鹳鹾麦" +
    "麸黄黉黩黪黾鼋鼍鼗鼹齐齑齿龀龃龄龅龆龇龈龉龊龋龌龙龚龛龟",
);

function simplifiedCharsIn(value) {
  const found = [];
  const seen = new Set();
  for (const ch of value) {
    if (simplifiedOnlyChars.has(ch) && !seen.has(ch)) {
      seen.add(ch);
      found.push(ch);
    }
  }
  return found;
}

const pluralSuffix = /_(?:zero|one|two|few|many|other)$/u;

function pluralBase(key) {
  return key.replace(pluralSuffix, "");
}

function referenceKeyFor(key, reference) {
  if (Object.hasOwn(reference, key)) return key;
  const base = pluralBase(key);
  return `${base}_other`;
}

function contractTokens(value) {
  return [
    ...(value.match(/\{\{\s*[^}]+?\s*\}\}/gu) ?? []),
    ...(value.match(/<\/?[A-Za-z0-9]+(?:\s[^>]*)?>/gu) ?? []),
  ].sort();
}

function expectedKeysForLocale(referenceKeys, locale) {
  const expected = new Set(referenceKeys);
  const pluralBases = referenceKeys
    .filter((key) => key.endsWith("_one"))
    .map((key) => key.slice(0, -"_one".length))
    .filter((base) => referenceKeys.includes(`${base}_other`));
  const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
  for (const base of pluralBases) {
    for (const key of [...expected])
      // The family's own forms only: `Key_chapter_one` is a form of `Key_chapter`, not of `Key`.
      if (pluralSuffix.test(key) && pluralBase(key) === base) expected.delete(key);
    for (const category of categories) expected.add(`${base}_${category}`);
  }
  return expected;
}

export function checkCatalogues(catalogues) {
  const reference = catalogues["en-US"]?.translation;
  if (!reference) return ["en-US: missing translation namespace"];

  const referenceKeys = Object.keys(reference).sort();
  const errors = [];
  for (const locale of supportedLocales) {
    const translated = catalogues[locale]?.translation;
    if (!translated) {
      errors.push(`${locale}: missing translation namespace`);
      continue;
    }

    const keys = Object.keys(translated).sort();
    const expectedKeys = expectedKeysForLocale(referenceKeys, locale);
    for (const key of expectedKeys) {
      const value = translated[key];
      if (typeof value !== "string" || value.trim() === "")
        errors.push(`${locale}:${key}: missing translation`);
      else {
        const referenceKey = referenceKeyFor(key, reference);
        const referenceValue = reference[referenceKey];
        if (typeof referenceValue !== "string")
          errors.push(`${locale}:${key}: missing en-US reference contract`);
        else if (contractTokens(value).join("\0") !== contractTokens(referenceValue).join("\0"))
          errors.push(
            `${locale}:${key}: placeholder/tag contract differs from en-US:${referenceKey}`,
          );
        if (
          locale !== "en-US" &&
          locale !== "en-GB" &&
          value === reference[key] &&
          !untranslatedTechnicalTerm.test(value.trim()) &&
          !sameAsEnglish.has(`${locale}:${key}`)
        ) {
          errors.push(`${locale}:${key}: untranslated English fallback`);
        }
        if (locale === "zh-TW") {
          const simplified = simplifiedCharsIn(value);
          if (simplified.length) {
            errors.push(
              `${locale}:${key}: simplified Chinese character(s) (${simplified.join("")})`,
            );
          }
        }
      }
    }
    for (const key of keys)
      if (!expectedKeys.has(key)) errors.push(`${locale}:${key}: obsolete key`);
  }
  return errors;
}

export async function loadCatalogues(catalogueDirectory) {
  const pairs = await Promise.all(
    supportedLocales.map(async (locale) => [
      locale,
      JSON.parse(await readFile(join(catalogueDirectory, `${locale}.json`), "utf8")),
    ]),
  );
  return Object.fromEntries(pairs);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const errors = checkCatalogues(await loadCatalogues(join(root, "src/translation")));
  if (errors.length) {
    console.error(`i18n completeness check failed with ${errors.length} issue(s):`);
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(`i18n completeness check passed for ${supportedLocales.length} locales.`);
  }
}
