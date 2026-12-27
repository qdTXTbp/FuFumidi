// DiffSinger 声库目录（自动生成，请勿手工编辑）
// 来源：ModelScope aihobbyist/ACG-DiffSinger-VoiceDB @ master
// 生成方式：node scripts/diffsinger-ms/sync.mjs
// 生成时间：2026-12-27T03:31:27.200Z
//
// 说明：
//   - 本文件是「模型管理 → DiffSinger」板块的唯一数据源，保证清单完整、不遗漏、不截断。
//   - 每个条目的 url 均为直连 ModelScope 官方地址，全球同源，不做镜像替换。
//   - placeholder=true 表示上游仅放了占位文件、尚无真实权重，UI 中标注为暂不可用。
//   - 上游仓库更新后，重新运行同步脚本即可刷新本文件。

const MS_REPO = {
  "owner": "aihobbyist",
  "name": "ACG-DiffSinger-VoiceDB",
  "revision": "master"
};

/** 直连 ModelScope 官方下载地址（全球同源） */
function msFileUrl(repoPath) {
  return `https://www.modelscope.cn/api/v1/models/${MS_REPO.owner}/${MS_REPO.name}/repo` +
    `?Revision=${MS_REPO.revision}&FilePath=${encodeURIComponent(repoPath)}`;
}

/** 目录结构：作品 → 分类 → 模型（共 171 条，其中可用 163 条、占位 8 条） */
const WORKS = [
 {
  "id": "starrail",
  "label": "崩坏：星穹铁道",
  "source": "星穹铁道",
  "categories": [
   {
    "source": "第二部分",
    "label": "第二部分",
    "desc": "星穹铁道声库（第二部分）",
    "models": [
     {
      "name": "黑天鹅",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/黑天鹅.zip",
      "size": 413523987,
      "sha256": "593ca93c4ee60f0d5b7074263af568b7864bf4601d7a5b43a2604eb21ab36636",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E9%BB%91%E5%A4%A9%E9%B9%85.zip"
     },
     {
      "name": "虎克",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/虎克.zip",
      "size": 413522958,
      "sha256": "c3ba4947d2dd4fd0db47304337b3935460e2cbb1a9d04d2e9a2e58ea8869cbb4",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E8%99%8E%E5%85%8B.zip"
     },
     {
      "name": "花火",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/花火.zip",
      "size": 413328353,
      "sha256": "9b47c960c42a46cefb42b669813dc37b5712e505f07dcb5085dd20105b3d8180",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E8%8A%B1%E7%81%AB.zip"
     },
     {
      "name": "黄泉",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/黄泉.zip",
      "size": 413167075,
      "sha256": "11b6d689e450c51d717f4b818f496bb7c28d0a0f79350ffcaf81e59ce93993d6",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E9%BB%84%E6%B3%89.zip"
     },
     {
      "name": "藿藿",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "双声线，包含藿藿和尾巴",
      "path": "星穹铁道/第二部分/藿藿.zip",
      "size": 413440545,
      "sha256": "84bf590974d9dffe350eb82faeb68d10269d7b0d3c4e833c96c9e8e85fd5e21f",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E8%97%BF%E8%97%BF.zip"
     },
     {
      "name": "姬子",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/姬子.zip",
      "size": 413097359,
      "sha256": "fcfcfd191fc4b2a30c64eef5135ec6cb10d825cf78dafe14cac19705ff7ce7f1",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E5%A7%AC%E5%AD%90.zip"
     },
     {
      "name": "加拉赫",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/加拉赫.zip",
      "size": 413222253,
      "sha256": "10eac5422bd30f081c742dadd5b152a30b17a1e32956254bd93e47242095d542",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E5%8A%A0%E6%8B%89%E8%B5%AB.zip"
     },
     {
      "name": "椒丘",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/椒丘.zip",
      "size": 413405849,
      "sha256": "aedbb8e473c8024733ecdbee25dddd7a58d4dba8d5641ceece82d31e47a54a15",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E6%A4%92%E4%B8%98.zip"
     },
     {
      "name": "杰帕德",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/杰帕德.zip",
      "size": 413751582,
      "sha256": "107a86562e76b8499d4a434284f68b06f6faca65f6af471c5eec1698ae4b89ec",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E6%9D%B0%E5%B8%95%E5%BE%B7.zip"
     },
     {
      "name": "景元",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/景元.zip",
      "size": 413277221,
      "sha256": "ab0a533f4ba29784ab3c0599e9ae988f3acdb68b4034825b7aa2185c69c984a8",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E6%99%AF%E5%85%83.zip"
     },
     {
      "name": "镜流",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/镜流.zip",
      "size": 413354483,
      "sha256": "032843a40a039d2ca20578ee319b4be941c0a9a7da822bc7305f6080494de684",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E9%95%9C%E6%B5%81.zip"
     },
     {
      "name": "卡芙卡",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/卡芙卡.zip",
      "size": 412769817,
      "sha256": "015712f494689d19d25d708f7bf0c0c5221a31205f2b51d4d87c57392a06c10f",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E5%8D%A1%E8%8A%99%E5%8D%A1.zip"
     },
     {
      "name": "开拓者(男)",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/开拓者(男).zip",
      "size": 413023675,
      "sha256": "7e4f4c3c7d2d7da79e56de3b3da82037c422e6d219c649a0402cd40a867d9038",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E5%BC%80%E6%8B%93%E8%80%85(%E7%94%B7).zip"
     },
     {
      "name": "开拓者(女)",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/开拓者(女).zip",
      "size": 412921308,
      "sha256": "07eb8700e5fb3e623e421d54d7d170956bd3c020d39f8c8172ffbb7de81357c1",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E5%BC%80%E6%8B%93%E8%80%85(%E5%A5%B3).zip"
     },
     {
      "name": "克拉拉",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/克拉拉.zip",
      "size": 412762208,
      "sha256": "b45e6245aeb10145f732974c3f5d7eb51eccbe4f1029c818102c000b05732f53",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E5%85%8B%E6%8B%89%E6%8B%89.zip"
     },
     {
      "name": "刻律德菈",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/刻律德菈.zip",
      "size": 413335763,
      "sha256": "b88692484a8353ae5f6ac8787386b9b57f338cf435135f25b5d7d03bd14bc22f",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E5%88%BB%E5%BE%8B%E5%BE%B7%E8%8F%88.zip"
     },
     {
      "name": "灵砂",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第二部分",
      "desc": "第二部分声库",
      "path": "星穹铁道/第二部分/灵砂.zip",
      "size": 413601675,
      "sha256": "64f1e10709ace8798683ae32ea3e6b8485bb296b435ebf5a20939870bd50728d",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86%2F%E7%81%B5%E7%A0%82.zip"
     }
    ]
   },
   {
    "source": "第三部分",
    "label": "第三部分",
    "desc": "星穹铁道声库（第三部分）",
    "models": [
     {
      "name": "流萤",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/流萤.zip",
      "size": 413113136,
      "sha256": "f009789eb197401a9fc69b9abef65993c4d0350a51340615f9bdbffc8ef9142f",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E6%B5%81%E8%90%A4.zip"
     },
     {
      "name": "卢卡",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/卢卡.zip",
      "size": 413174515,
      "sha256": "1a8e349961152450a275dad136fefae1f16d6bd78ec3bca83f5709251ab57938",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E5%8D%A2%E5%8D%A1.zip"
     },
     {
      "name": "乱破",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/乱破.zip",
      "size": 413785236,
      "sha256": "91f0262512ef5c3ac418c92659758687a2eeca5c1d8c3a6a9d77a0dbfdead11d",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E4%B9%B1%E7%A0%B4.zip"
     },
     {
      "name": "罗刹",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/罗刹.zip",
      "size": 413135331,
      "sha256": "4fc8bd458eb4e4286b342824f30a0868f855624b0a45f80581a853d3b88c00f1",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E7%BD%97%E5%88%B9.zip"
     },
     {
      "name": "米沙",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/米沙.zip",
      "size": 413181172,
      "sha256": "3d044ed584b53200d26a8660214c293c7e878baa5b244ae2fc491a5d7e7931c3",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E7%B1%B3%E6%B2%99.zip"
     },
     {
      "name": "貊泽",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/貊泽.zip",
      "size": 413446420,
      "sha256": "8e06fbaf2111b902376407790a7ddfc59a2f8c249151e4f7cb84b83a6c8cff7f",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E8%B2%8A%E6%B3%BD.zip"
     },
     {
      "name": "那刻夏",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/那刻夏.zip",
      "size": 412957366,
      "sha256": "b9827011cc24d0453fad8dd0f857a64d20d15953036295e38d7ceb75a04d6253",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E9%82%A3%E5%88%BB%E5%A4%8F.zip"
     },
     {
      "name": "娜塔莎",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/娜塔莎.zip",
      "size": 413070481,
      "sha256": "663763df803dad8cc524f0e337ac94ae7da86e50fda5a7d33b9e0edf79ab5480",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E5%A8%9C%E5%A1%94%E8%8E%8E.zip"
     },
     {
      "name": "佩拉",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/佩拉.zip",
      "size": 413064938,
      "sha256": "e2398f52da5efdf454ba4c5b505eb01b710cf21a02e214b30bc7991a1f4b4f0e",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E4%BD%A9%E6%8B%89.zip"
     },
     {
      "name": "青雀",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/青雀.zip",
      "size": 413645350,
      "sha256": "9837281f3300df52372d7943241f4c7f44a273b6b8bc8982a5601678cf6be878",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E9%9D%92%E9%9B%80.zip"
     },
     {
      "name": "刃",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/刃.zip",
      "size": 413319789,
      "sha256": "cda4f4817c54bddcd0e4e1489b9690372a15485c03f9c3fcc213c3086073bc3b",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E5%88%83.zip"
     },
     {
      "name": "阮•梅",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/阮•梅.zip",
      "size": 413500509,
      "sha256": "803629893d4557a35aafb782e7acf26437725538f92b66594725f72cbe11d8a9",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E9%98%AE%E2%80%A2%E6%A2%85.zip"
     },
     {
      "name": "赛飞儿",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/赛飞儿.zip",
      "size": 413127221,
      "sha256": "b98cf7532b2711b6fc2c4c1537f28d65ff975a176f8054ed22e1efe5fbbf87ad",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E8%B5%9B%E9%A3%9E%E5%84%BF.zip"
     },
     {
      "name": "三月七",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/三月七.zip",
      "size": 413239006,
      "sha256": "51b58883e3c4e82a0066d685471688664b7e1c7ec146b4c76ff9469c40f6f8b9",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E4%B8%89%E6%9C%88%E4%B8%83.zip"
     },
     {
      "name": "桑博",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/桑博.zip",
      "size": 413401153,
      "sha256": "9b499adb67a9b8aae7716e59bc2cbe85d9d5c97939ca1756407c963767479e27",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E6%A1%91%E5%8D%9A.zip"
     },
     {
      "name": "砂金",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/砂金.zip",
      "size": 412900436,
      "sha256": "1b9b496bf333753c41843263e5d2cbda78cda4a1a80587e8bde0339c5b35fb93",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E7%A0%82%E9%87%91.zip"
     },
     {
      "name": "素裳",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/素裳.zip",
      "size": 413073154,
      "sha256": "05f2e41450289a634e56e469a1412d116f329cc033e1dcce6d2c1a1805dc2f98",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E7%B4%A0%E8%A3%B3.zip"
     },
     {
      "name": "缇宝",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第三部分",
      "desc": "第三部分声库",
      "path": "星穹铁道/第三部分/缇宝.zip",
      "size": 413042919,
      "sha256": "236316911677f2a7f67b9178698a397ec6eb04c860c2c6dc5e184239e05ab5c2",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%89%E9%83%A8%E5%88%86%2F%E7%BC%87%E5%AE%9D.zip"
     }
    ]
   },
   {
    "source": "第四部分",
    "label": "第四部分",
    "desc": "星穹铁道声库（第四部分）",
    "models": [
     {
      "name": "玲可",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/玲可.zip",
      "size": 412952302,
      "sha256": "1f22d4ff8135b1beaadcf8c564ab26e19c7afc8a6988a6058b34ce517cd9e6b0",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E7%8E%B2%E5%8F%AF.zip"
     },
     {
      "name": "停云",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/停云.zip",
      "size": 413239338,
      "sha256": "3116388c61112a34fcb06209e2aa984f91b6d6de4ae92bcfa5d0c372352159e8",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E5%81%9C%E4%BA%91.zip"
     },
     {
      "name": "托帕&账账",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/托帕&账账.zip",
      "size": 412981564,
      "sha256": "cf9879814d1aa9d81ab040f93ac36248525b6903d98ec6d93c34e9bdf5f66d02",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E6%89%98%E5%B8%95%26%E8%B4%A6%E8%B4%A6.zip"
     },
     {
      "name": "瓦尔特",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/瓦尔特.zip",
      "size": 412966891,
      "sha256": "d0508295973e272e6d0eac99c10d15cb3aa5a7e9c12f83b11cf38ace45601acb",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E7%93%A6%E5%B0%94%E7%89%B9.zip"
     },
     {
      "name": "万敌",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/万敌.zip",
      "size": 413270738,
      "sha256": "549a8f60b1930e2a5116cc66902a7394e5ae13dc2002bb44e94d03542e580ff1",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E4%B8%87%E6%95%8C.zip"
     },
     {
      "name": "忘归人",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/忘归人.zip",
      "size": 413349691,
      "sha256": "8c54175889c81656f59a69c484c08f6b1c89f867632163a03ba62bbdc6b68ae0",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E5%BF%98%E5%BD%92%E4%BA%BA.zip"
     },
     {
      "name": "希儿",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/希儿.zip",
      "size": 413378181,
      "sha256": "5ebc794a0340b16441b3a0f03663b452b220dc24b3b1b030c030007247e7c0c1",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E5%B8%8C%E5%84%BF.zip"
     },
     {
      "name": "希露瓦",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/希露瓦.zip",
      "size": 413542392,
      "sha256": "57a1c13fa0966a37190d005bc2cfee5b23a0d7b80213dc67c75ea45835d459dd",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E5%B8%8C%E9%9C%B2%E7%93%A6.zip"
     },
     {
      "name": "遐蝶",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/遐蝶.zip",
      "size": 412972481,
      "sha256": "693fcd616141f1c1c92856dd77cf7e514236362f47993b4963404ec040f03d8c",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E9%81%90%E8%9D%B6.zip"
     },
     {
      "name": "星期日",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/星期日.zip",
      "size": 413763750,
      "sha256": "cc2b324f3ee80c323f5d96e3b38560542383cbefa629394293f224ad76c6ab57",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E6%98%9F%E6%9C%9F%E6%97%A5.zip"
     },
     {
      "name": "雪衣",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/雪衣.zip",
      "size": 417260439,
      "sha256": "c71d7a927996102afcc4dde57d0edecaaec43c08d39e4540f6888a1d4310b731",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E9%9B%AA%E8%A1%A3.zip"
     },
     {
      "name": "彦卿",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/彦卿.zip",
      "size": 413343151,
      "sha256": "9585ef9ff84a1324b6591bfbd90924365f5b9b56c896a4131c64952d8af00767",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E5%BD%A6%E5%8D%BF.zip"
     },
     {
      "name": "银狼",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/银狼.zip",
      "size": 413055529,
      "sha256": "f6854ebcac280b5a61c8ff4c41e2206acb3a51e66ce238ea13dea9058710d155",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E9%93%B6%E7%8B%BC.zip"
     },
     {
      "name": "银枝",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/银枝.zip",
      "size": 412911192,
      "sha256": "392894aa1c21bceec77b59d8d56e6bad07bb45a4869a22b1920376b79882167e",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E9%93%B6%E6%9E%9D.zip"
     },
     {
      "name": "驭空",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/驭空.zip",
      "size": 413228529,
      "sha256": "0d8854125789f87f91c4e3257a6557874be1ae6968a846bf97afd156d7cdb4bb",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E9%A9%AD%E7%A9%BA.zip"
     },
     {
      "name": "云璃",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/云璃.zip",
      "size": 413328821,
      "sha256": "ff31918cb7a07938ad881aeeadda0582d85316527b18adc1f87b39c6fff5a016",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E4%BA%91%E7%92%83.zip"
     },
     {
      "name": "真理医生",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/真理医生.zip",
      "size": 412853006,
      "sha256": "ee38cd5d4bf54954e63abe4c997c38da6dd7f45cd1659423ad3103941aabd6df",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E7%9C%9F%E7%90%86%E5%8C%BB%E7%94%9F.zip"
     },
     {
      "name": "知更鸟",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第四部分",
      "desc": "第四部分声库",
      "path": "星穹铁道/第四部分/知更鸟.zip",
      "size": 414068647,
      "sha256": "81811904bcb2cc05afe95840fb404b4dc42ce23650179e0ff862ede086fde2d5",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E5%9B%9B%E9%83%A8%E5%88%86%2F%E7%9F%A5%E6%9B%B4%E9%B8%9F.zip"
     }
    ]
   },
   {
    "source": "第五部分",
    "label": "第五部分",
    "desc": "星穹铁道声库（第五部分）",
    "models": [
     {
      "name": "可可利亚",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第五部分",
      "desc": "第五部分声库",
      "path": "星穹铁道/第五部分/可可利亚.zip",
      "size": 10539656,
      "sha256": "ae05f408d18fbfeb6956aeb5998950f6906d8da3e7c80cd2de63755da79c06b1",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%94%E9%83%A8%E5%88%86%2F%E5%8F%AF%E5%8F%AF%E5%88%A9%E4%BA%9A.zip"
     },
     {
      "name": "帕姆",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第五部分",
      "desc": "第五部分声库",
      "path": "星穹铁道/第五部分/帕姆.zip",
      "size": 10443525,
      "sha256": "e6a20ad9dceca87545b394991438e259752844acbacb937aaa0b4dbb884303c9",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%94%E9%83%A8%E5%88%86%2F%E5%B8%95%E5%A7%86.zip"
     },
     {
      "name": "昔涟",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第五部分",
      "desc": "第五部分声库",
      "path": "星穹铁道/第五部分/昔涟.zip",
      "size": 9990752,
      "sha256": "9eaa15ff7399b078ee21bc96a5be5c75f4e921cd4e9c75efd4cff124000c68c5",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%BA%94%E9%83%A8%E5%88%86%2F%E6%98%94%E6%B6%9F.zip"
     }
    ]
   },
   {
    "source": "第一部分",
    "label": "第一部分",
    "desc": "星穹铁道声库（第一部分）",
    "models": [
     {
      "name": "阿格莱雅",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/阿格莱雅.zip",
      "size": 413089975,
      "sha256": "b06766bd85c614f2f21c7dd090d721c9bf49918bb62b7844f2431c4bcd1af57a",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E9%98%BF%E6%A0%BC%E8%8E%B1%E9%9B%85.zip"
     },
     {
      "name": "阿兰",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/阿兰.zip",
      "size": 412784779,
      "sha256": "3ef7645d464725a53e183f5f759eb7703e57868af5aa2a8f8897783103171264",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E9%98%BF%E5%85%B0.zip"
     },
     {
      "name": "艾丝妲",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/艾丝妲.zip",
      "size": 412839502,
      "sha256": "aea88243290a5599b3a7843c2dc07ea8d060b17571bb54c91e36a4433fd13bd7",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E8%89%BE%E4%B8%9D%E5%A6%B2.zip"
     },
     {
      "name": "白厄",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/白厄.zip",
      "size": 416229832,
      "sha256": "96ad4a18dbc718d77ff8800247c6e42ea7fd770a4c14c49885b30b31d2f4b553",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E7%99%BD%E5%8E%84.zip"
     },
     {
      "name": "白露",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/白露.zip",
      "size": 413389129,
      "sha256": "192ad7c17fed105ae3aed787c486d4be33b4ca6168acf311cd6433802f58694e",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E7%99%BD%E9%9C%B2.zip"
     },
     {
      "name": "波提欧",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/波提欧.zip",
      "size": 413269747,
      "sha256": "54a592b3df4a0c90d60e628aade287cf737b1fb61b909bad886f7e9225b914c7",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E6%B3%A2%E6%8F%90%E6%AC%A7.zip"
     },
     {
      "name": "布洛妮娅",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/布洛妮娅.zip",
      "size": 413523622,
      "sha256": "e3591fe69cdccb37b0707ea766d964c9192ba10d29f624fedf2b7acc9f508f99",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E5%B8%83%E6%B4%9B%E5%A6%AE%E5%A8%85.zip"
     },
     {
      "name": "大黑塔",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/大黑塔.zip",
      "size": 412999481,
      "sha256": "1b2fc924607ba96ecbdf8bdc78735bec5757164b9a56cd1c540a995613dd4919",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E5%A4%A7%E9%BB%91%E5%A1%94.zip"
     },
     {
      "name": "丹恒",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/丹恒.zip",
      "size": 413024445,
      "sha256": "c292053a0dcddfd6090f04ca2a51572ff7cf669c474b43e5e0287e17ae48fd76",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E4%B8%B9%E6%81%92.zip"
     },
     {
      "name": "飞霄",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/飞霄.zip",
      "size": 414997026,
      "sha256": "6c05c9e9d549493cebd8650bca04875b2696c3b7cd40deb66796068cdb43dfd3",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E9%A3%9E%E9%9C%84.zip"
     },
     {
      "name": "翡翠",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/翡翠.zip",
      "size": 413060049,
      "sha256": "0e81c8f2f38d19eea664ceccd10b005bff846c2cd5de37ec0f9681517c67b257",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E7%BF%A1%E7%BF%A0.zip"
     },
     {
      "name": "风堇",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/风堇.zip",
      "size": 413534423,
      "sha256": "2860478115431f49fb35105f67c826d592acb4c4562f435562c2c9632fab72f0",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E9%A3%8E%E5%A0%87.zip"
     },
     {
      "name": "符玄",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/符玄.zip",
      "size": 412954131,
      "sha256": "f6774ba448eaf3273ed581c040a8711b1c54d7e0b3b3104dbff636f3e118861c",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E7%AC%A6%E7%8E%84.zip"
     },
     {
      "name": "桂乃芬",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/桂乃芬.zip",
      "size": 413141477,
      "sha256": "e9d23ed8e3b23322c0e743b1a7e2571c771175df2d6d6e9f2b18ce7f5134c664",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E6%A1%82%E4%B9%83%E8%8A%AC.zip"
     },
     {
      "name": "海瑟音",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/海瑟音.zip",
      "size": 413400772,
      "sha256": "51aaf92f0d3cb3e37414f340930905498a25f55ff462ffbaddca7b10cec0ced4",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E6%B5%B7%E7%91%9F%E9%9F%B3.zip"
     },
     {
      "name": "寒鸦",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/寒鸦.zip",
      "size": 413026232,
      "sha256": "3bd9ed468713d937929a77635c99b2c54c8d03af91262219cf64a9a05775eacb",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E5%AF%92%E9%B8%A6.zip"
     },
     {
      "name": "黑塔",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/黑塔.zip",
      "size": 413063421,
      "sha256": "152fe3532482af508d4ac2a8222b3e693198515e8f0fbb7d623e79d704bc9267",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2F%E9%BB%91%E5%A1%94.zip"
     },
     {
      "name": "Saber",
      "work": "崩坏：星穹铁道",
      "workId": "starrail",
      "category": "第一部分",
      "desc": "第一部分声库",
      "path": "星穹铁道/第一部分/Saber.zip",
      "size": 412896714,
      "sha256": "e95beed018b3543926985b5360ce3c5c5de7d64bec2ae2376dfdac3af81d32d5",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E6%98%9F%E7%A9%B9%E9%93%81%E9%81%93%2F%E7%AC%AC%E4%B8%80%E9%83%A8%E5%88%86%2FSaber.zip"
     }
    ]
   }
  ]
 },
 {
  "id": "genshin",
  "label": "原神",
  "source": "原神",
  "categories": [
   {
    "source": "稻妻城",
    "label": "稻妻城",
    "desc": "稻妻地区角色声库",
    "models": [
     {
      "name": "八重神子",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/八重神子.zip",
      "size": 413164057,
      "sha256": "7fe5bc74d168f5136918d7510318df91ec89332403d19a7588c366794abc9b91",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E5%85%AB%E9%87%8D%E7%A5%9E%E5%AD%90.zip"
     },
     {
      "name": "枫原万叶",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/枫原万叶.zip",
      "size": 413079741,
      "sha256": "f98a815077f90f4f8fe73769f26f0e09e27712e463f027d29e14a5716e32e3c0",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E6%9E%AB%E5%8E%9F%E4%B8%87%E5%8F%B6.zip"
     },
     {
      "name": "荒泷一斗",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/荒泷一斗.zip",
      "size": 413113670,
      "sha256": "fb8cd237b8a43c7b31e407ae4ced4f34863bb17be41615f2ba574bee7443c863",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E8%8D%92%E6%B3%B7%E4%B8%80%E6%96%97.zip"
     },
     {
      "name": "九条裟罗",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/九条裟罗.zip",
      "size": 413076287,
      "sha256": "5c283d43fe046c6840414c6033d46346145c4a3eac1c61b81849cc2350b55e85",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E4%B9%9D%E6%9D%A1%E8%A3%9F%E7%BD%97.zip"
     },
     {
      "name": "久岐忍",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/久岐忍.zip",
      "size": 412903401,
      "sha256": "2aa201f3a57ea354e57df646878d336f3a3f28ae507b820a900c8646243d0ae3",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E4%B9%85%E5%B2%90%E5%BF%8D.zip"
     },
     {
      "name": "雷电将军",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/雷电将军.zip",
      "size": 413212644,
      "sha256": "619ba548b695284d12dc04fcf51d3921a998f1f5195c3265bda5b1253eeec2ad",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E9%9B%B7%E7%94%B5%E5%B0%86%E5%86%9B.zip"
     },
     {
      "name": "鹿野院平藏",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/鹿野院平藏.zip",
      "size": 413033268,
      "sha256": "c224d99d193b89c72e037adc2e30dc4c33675da908a3359015e3d3da486b14d3",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E9%B9%BF%E9%87%8E%E9%99%A2%E5%B9%B3%E8%97%8F.zip"
     },
     {
      "name": "梦见月瑞希",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/梦见月瑞希.zip",
      "size": 412897357,
      "sha256": "6f9f7072dd64d66a6b6fe7b93f7c85ebc657d7815f78c1d33ca3fc6edeac5064",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E6%A2%A6%E8%A7%81%E6%9C%88%E7%91%9E%E5%B8%8C.zip"
     },
     {
      "name": "绮良良",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/绮良良.zip",
      "size": 413060238,
      "sha256": "4e9651a50562ae94e8fa68e45f5af614f20e0bfed7ca33c01bcf02c45163be44",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E7%BB%AE%E8%89%AF%E8%89%AF.zip"
     },
     {
      "name": "珊瑚宫心海",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/珊瑚宫心海.zip",
      "size": 413203345,
      "sha256": "ccde779267d1ff1af9623f22b0f83b1ac2df6dde571d7a9b23626708a3cef948",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E7%8F%8A%E7%91%9A%E5%AE%AB%E5%BF%83%E6%B5%B7.zip"
     },
     {
      "name": "神里绫华",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/神里绫华.zip",
      "size": 412887115,
      "sha256": "9c48e78adf957cf0e63b17eacb5672c53378ed267c527184d6d464c761e7e67e",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E7%A5%9E%E9%87%8C%E7%BB%AB%E5%8D%8E.zip"
     },
     {
      "name": "神里绫人",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/神里绫人.zip",
      "size": 413133833,
      "sha256": "8af5043d80fad74c3a6b6237c3657a12f5c0afa003f971d89c1f2f3bb76bed78",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E7%A5%9E%E9%87%8C%E7%BB%AB%E4%BA%BA.zip"
     },
     {
      "name": "托马",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/托马.zip",
      "size": 413056706,
      "sha256": "68a2b74efb835d7b38c3c3f2b0176670c5af754376389751d594b7d3a0c9e269",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E6%89%98%E9%A9%AC.zip"
     },
     {
      "name": "五郎",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/五郎.zip",
      "size": 413058199,
      "sha256": "06fe907acca46d8d0d6852b9980aafa25c2ba31e676c3cb7e1e3832adb904fa9",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E4%BA%94%E9%83%8E.zip"
     },
     {
      "name": "宵宫",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/宵宫.zip",
      "size": 413026485,
      "sha256": "1a1604c51b692bace30e6ea42bc08591f39304a6999e35504239993af41130e0",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E5%AE%B5%E5%AE%AB.zip"
     },
     {
      "name": "早柚",
      "work": "原神",
      "workId": "genshin",
      "category": "稻妻城",
      "desc": "稻妻城声库",
      "path": "原神/稻妻城/早柚.zip",
      "size": 413028220,
      "sha256": "6392283964966674d4381c9a6f3850fef032c71e5a81089d2d9889a2c8e4b5bc",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%A8%BB%E5%A6%BB%E5%9F%8E%2F%E6%97%A9%E6%9F%9A.zip"
     }
    ]
   },
   {
    "source": "枫丹廷",
    "label": "枫丹廷",
    "desc": "枫丹地区角色声库",
    "models": [
     {
      "name": "阿蕾奇诺",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/阿蕾奇诺.zip",
      "size": 412849359,
      "sha256": "103003dc0898ea23e187af3ad685b88424d5fa01dd40208e39075d29c0e35fe8",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E9%98%BF%E8%95%BE%E5%A5%87%E8%AF%BA.zip"
     },
     {
      "name": "艾梅莉埃",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/艾梅莉埃.zip",
      "size": 412849822,
      "sha256": "3796e6c41f55c1b657912b7d45a526aa2a51fdedc3b915e918fff2d89572cdc6",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E8%89%BE%E6%A2%85%E8%8E%89%E5%9F%83.zip"
     },
     {
      "name": "菲米尼",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/菲米尼.zip",
      "size": 412883649,
      "sha256": "aa9df53bed5c5b87b24eddccc24a4dc8c0d1b1ff7ddb00f260d121a8baa5802b",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E8%8F%B2%E7%B1%B3%E5%B0%BC.zip"
     },
     {
      "name": "芙宁娜",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/芙宁娜.zip",
      "size": 412811232,
      "sha256": "a6f26dc29a7854430bbd46ba9899aae0ac7dae3d264df151eebae5d79f1be66d",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E8%8A%99%E5%AE%81%E5%A8%9C.zip"
     },
     {
      "name": "克洛琳德",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/克洛琳德.zip",
      "size": 412911280,
      "sha256": "8633d6c51be64d34207e9d3adc3c96abf4f207b5023221c53f35612d94a12889",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E5%85%8B%E6%B4%9B%E7%90%B3%E5%BE%B7.zip"
     },
     {
      "name": "莱欧斯利",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/莱欧斯利.zip",
      "size": 412878510,
      "sha256": "e349b886511f79403a8c478af427b1a63d5380b1b666d9679618fa1d0120ee1a",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E8%8E%B1%E6%AC%A7%E6%96%AF%E5%88%A9.zip"
     },
     {
      "name": "林尼",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/林尼.zip",
      "size": 412715237,
      "sha256": "70d4855036789ab0358b44a8e197f6812626ba7f3a4c55e13a1d6e38767d6bcd",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E6%9E%97%E5%B0%BC.zip"
     },
     {
      "name": "那维莱特",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/那维莱特.zip",
      "size": 412879629,
      "sha256": "187f75e8e62697100263405af4624918521de968f7e8ed2dfec33ed9dade3e6e",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E9%82%A3%E7%BB%B4%E8%8E%B1%E7%89%B9.zip"
     },
     {
      "name": "娜维娅",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/娜维娅.zip",
      "size": 412894312,
      "sha256": "5b86f15f75c00f484b7978c7e751e4683ee3a2d6eab5be2dad9472727ce49830",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E5%A8%9C%E7%BB%B4%E5%A8%85.zip"
     },
     {
      "name": "千织",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/千织.zip",
      "size": 412853621,
      "sha256": "d3b19406488346b92aaa408af51f08e4c01f08e661592f3c23ef15a4c5556ea8",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E5%8D%83%E7%BB%87.zip"
     },
     {
      "name": "希格雯",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/希格雯.zip",
      "size": 412830307,
      "sha256": "68d08b5a4547a1e2d0dbeebedcbeef182ca9eb58ae0bb4303643bd8b39694fdd",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E5%B8%8C%E6%A0%BC%E9%9B%AF.zip"
     },
     {
      "name": "夏沃蕾",
      "work": "原神",
      "workId": "genshin",
      "category": "枫丹廷",
      "desc": "枫丹廷声库",
      "path": "原神/枫丹廷/夏沃蕾.zip",
      "size": 412877469,
      "sha256": "3913e29e5e4df21098a09725b7ab0902af431a8072d0a5640f336c84226551d0",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9E%AB%E4%B8%B9%E5%BB%B7%2F%E5%A4%8F%E6%B2%83%E8%95%BE.zip"
     }
    ]
   },
   {
    "source": "降临者",
    "label": "降临者",
    "desc": "降临者 / 主角阵营声库",
    "models": [
     {
      "name": "戴因斯雷布",
      "work": "原神",
      "workId": "genshin",
      "category": "降临者",
      "desc": "降临者声库",
      "path": "原神/降临者/戴因斯雷布.zip",
      "size": 412786236,
      "sha256": "8a667c677bdcdef4fb21773dd21e63ef8f2f08dd22f4e2bf010fa6540f906d22",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%99%8D%E4%B8%B4%E8%80%85%2F%E6%88%B4%E5%9B%A0%E6%96%AF%E9%9B%B7%E5%B8%83.zip"
     },
     {
      "name": "空",
      "work": "原神",
      "workId": "genshin",
      "category": "降临者",
      "desc": "降临者声库",
      "path": "原神/降临者/空.zip",
      "size": 412976194,
      "sha256": "c5aa3a2424fc4c5746a070ac6d8b4a4088e41c38e8edc0dc97e0c5308e9e4e41",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%99%8D%E4%B8%B4%E8%80%85%2F%E7%A9%BA.zip"
     },
     {
      "name": "派蒙",
      "work": "原神",
      "workId": "genshin",
      "category": "降临者",
      "desc": "降临者声库",
      "path": "原神/降临者/派蒙.zip",
      "size": 412952173,
      "sha256": "2e8be3c58196b17be5c857476ecde7ea0c6c482b62a8d4439abe0940aa6ac27f",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%99%8D%E4%B8%B4%E8%80%85%2F%E6%B4%BE%E8%92%99.zip"
     },
     {
      "name": "荧",
      "work": "原神",
      "workId": "genshin",
      "category": "降临者",
      "desc": "降临者声库",
      "path": "原神/降临者/荧.zip",
      "size": 413062589,
      "sha256": "7488c47b3f4880e1fad9c8b2b72190f9e18204fdfa37abdab15dc5bc04a37f9d",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%99%8D%E4%B8%B4%E8%80%85%2F%E8%8D%A7.zip"
     }
    ]
   },
   {
    "source": "璃月港",
    "label": "璃月港",
    "desc": "璃月地区角色声库",
    "models": [
     {
      "name": "白术",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "双声线，包含白术和长生",
      "path": "原神/璃月港/白术.zip",
      "size": 413165550,
      "sha256": "1afdc8eac57ff0f9f895fb1de648361c1541396e83c686a15ac0f634ec75e817",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E7%99%BD%E6%9C%AF.zip"
     },
     {
      "name": "北斗",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/北斗.zip",
      "size": 412940969,
      "sha256": "57375824b3dbc9b98b0e0733b9f7abe2faf7da58981cd2fed23a09e0b2a650e3",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E5%8C%97%E6%96%97.zip"
     },
     {
      "name": "达达利亚",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/达达利亚.zip",
      "size": 412998592,
      "sha256": "d8ae0b05346d54787671f16873cf9d5007d3792092aae767204663212e9c4b74",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E8%BE%BE%E8%BE%BE%E5%88%A9%E4%BA%9A.zip"
     },
     {
      "name": "甘雨",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/甘雨.zip",
      "size": 412835528,
      "sha256": "2fb264c97e93769a13c0cac297d1689abd54ee703e2d5c9e190d025b1116bd5a",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E7%94%98%E9%9B%A8.zip"
     },
     {
      "name": "胡桃",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/胡桃.zip",
      "size": 412968452,
      "sha256": "a3f30826dd745bd24c247cc4396b813738df9ef982abaf0c2b2d9d9184124adf",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E8%83%A1%E6%A1%83.zip"
     },
     {
      "name": "嘉明",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/嘉明.zip",
      "size": 412896013,
      "sha256": "32545267af82389d65dc61dd9b144042c850d2705d9216a9f93f07e96cb0d492",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E5%98%89%E6%98%8E.zip"
     },
     {
      "name": "刻晴",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/刻晴.zip",
      "size": 412906954,
      "sha256": "438abcb39fc0b898f396e9d9ed7c3360c0b338376c2f3d924aec38d5805f927f",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E5%88%BB%E6%99%B4.zip"
     },
     {
      "name": "蓝砚",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/蓝砚.zip",
      "size": 413612035,
      "sha256": "43c02f2b9b94a93476613c0ac6217d597c83cd395072d294ca1a704baa4f46c1",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E8%93%9D%E7%A0%9A.zip"
     },
     {
      "name": "凝光",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/凝光.zip",
      "size": 413007491,
      "sha256": "215610d093e95388089fc26752f2b1e341aaef1f53435ab5e0bcb5b938f677ac",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E5%87%9D%E5%85%89.zip"
     },
     {
      "name": "七七",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/七七.zip",
      "size": 413019449,
      "sha256": "9414a5c2d0f0dbc06150389e9f0b64a01570ed0fc29aa2553be4c1a3e5213d88",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E4%B8%83%E4%B8%83.zip"
     },
     {
      "name": "申鹤",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/申鹤.zip",
      "size": 413067447,
      "sha256": "17e42e6f67c0c71f598383775033f95e172f9b58e01528ce49e347878f43971e",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E7%94%B3%E9%B9%A4.zip"
     },
     {
      "name": "闲云",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/闲云.zip",
      "size": 413103716,
      "sha256": "383348fc5a5ec18a2ed8ed109bb152ce5d211ca6b2b8ee1d87914e84cbba75ff",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E9%97%B2%E4%BA%91.zip"
     },
     {
      "name": "香菱",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/香菱.zip",
      "size": 412750557,
      "sha256": "34611ffced7919c2b41de113b39ee90bf648bc88232c3ca05b0748e0159d898c",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E9%A6%99%E8%8F%B1.zip"
     },
     {
      "name": "魈",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/魈.zip",
      "size": 413049669,
      "sha256": "db15d889bb620635e3c6ae8d7e5cafe19eca4394dc2c97871d533ffca4424dbd",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E9%AD%88.zip"
     },
     {
      "name": "辛焱",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/辛焱.zip",
      "size": 412974061,
      "sha256": "e3b0cbf9e5ff0c939cb2021658aab6c801f6f4767b971e45117b86237f4ce91f",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E8%BE%9B%E7%84%B1.zip"
     },
     {
      "name": "行秋",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/行秋.zip",
      "size": 412810272,
      "sha256": "dc70b1f7f4021e1b0fc7112cf71ae34c42c0f2fd659a6c4776d02de2217dd7ed",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E8%A1%8C%E7%A7%8B.zip"
     },
     {
      "name": "烟绯",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/烟绯.zip",
      "size": 413064240,
      "sha256": "20e5b59eab155eba282eab623bc814db055d69c74166b655500a3760e2751eb7",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E7%83%9F%E7%BB%AF.zip"
     },
     {
      "name": "瑶瑶",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/瑶瑶.zip",
      "size": 413019565,
      "sha256": "4f3a4487e3e8a9617fb83ed2bfe918e5dec95a24cb131b4afa66ce9448a96d1f",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E7%91%B6%E7%91%B6.zip"
     },
     {
      "name": "夜兰",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/夜兰.zip",
      "size": 412884665,
      "sha256": "044104feb3bc5a7e284c9a2759b908b6580a9c230e82619666bd27ddf95a5ed7",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E5%A4%9C%E5%85%B0.zip"
     },
     {
      "name": "云堇",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/云堇.zip",
      "size": 412982662,
      "sha256": "909c6fe2b5518c9b10c5014b0da85fb59d9e172a1f86119656e0e307276732cd",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E4%BA%91%E5%A0%87.zip"
     },
     {
      "name": "钟离",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/钟离.zip",
      "size": 412924625,
      "sha256": "c38eb5de2473f6f4b46ab48ddfad8e74614a9102e35ca0f6405b317e6209afa3",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E9%92%9F%E7%A6%BB.zip"
     },
     {
      "name": "重云",
      "work": "原神",
      "workId": "genshin",
      "category": "璃月港",
      "desc": "璃月港声库",
      "path": "原神/璃月港/重云.zip",
      "size": 412733768,
      "sha256": "24f0358567a3d065b7a16080d778c264ccfc436defd9871517d2fc9802be373f",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%92%83%E6%9C%88%E6%B8%AF%2F%E9%87%8D%E4%BA%91.zip"
     }
    ]
   },
   {
    "source": "蒙德城",
    "label": "蒙德城",
    "desc": "蒙德地区角色声库",
    "models": [
     {
      "name": "阿贝多",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/阿贝多.zip",
      "size": 412771099,
      "sha256": "a3d31aa964db8e6a90bba85e4eeb14ab018838490e48eaf09a6a624d5bd42776",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E9%98%BF%E8%B4%9D%E5%A4%9A.zip"
     },
     {
      "name": "埃洛伊",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/埃洛伊.zip",
      "size": 413045410,
      "sha256": "aa3de05c2bb76971fe012ae629b16848c568ae0e6d6f1ef8d661eb6bd4dd1f06",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E5%9F%83%E6%B4%9B%E4%BC%8A.zip"
     },
     {
      "name": "安柏",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/安柏.zip",
      "size": 412871068,
      "sha256": "b520a92c0ecb22c80cba923245410d563b6e44bb953a4dcc856b251b1a975cee",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E5%AE%89%E6%9F%8F.zip"
     },
     {
      "name": "芭芭拉",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/芭芭拉.zip",
      "size": 412885294,
      "sha256": "466af7ac29a7c731c9ab901df75d551987fd8bda37ccdd0f2d1568b72f1dd679",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E8%8A%AD%E8%8A%AD%E6%8B%89.zip"
     },
     {
      "name": "班尼特",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/班尼特.zip",
      "size": 412847760,
      "sha256": "cfaf43d8dfac51dec7bd8b05076cf4fba469509faa703e8f50c06f55ef4e50ce",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E7%8F%AD%E5%B0%BC%E7%89%B9.zip"
     },
     {
      "name": "迪奥娜",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/迪奥娜.zip",
      "size": 412882378,
      "sha256": "e387fdd9905f4e84673bccad6bfa18f4f05c58e39882d06ea8629ff14379c416",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E8%BF%AA%E5%A5%A5%E5%A8%9C.zip"
     },
     {
      "name": "迪卢克",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/迪卢克.zip",
      "size": 412897641,
      "sha256": "471ec461ab499498032d44e28ce91bb9e9e40b58a630ade72be11c1e5e4a7700",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E8%BF%AA%E5%8D%A2%E5%85%8B.zip"
     },
     {
      "name": "菲谢尔",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "双声线，包含菲谢尔和奥兹",
      "path": "原神/蒙德城/菲谢尔.zip",
      "size": 412915774,
      "sha256": "c20ea3605351682d1ed53898eb0333123d56da0f4ba39453943d5f011f662abb",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E8%8F%B2%E8%B0%A2%E5%B0%94.zip"
     },
     {
      "name": "凯亚",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/凯亚.zip",
      "size": 412987485,
      "sha256": "c6607a17b5a7ea965ddbca6294c51ce0c4398de853d4cc1d52748a654d6bc702",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E5%87%AF%E4%BA%9A.zip"
     },
     {
      "name": "可莉",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/可莉.zip",
      "size": 412917910,
      "sha256": "76fc5a701bae7ab0bf8f7a946c854f80089e26cd389d44cc2486a47b592e8abd",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E5%8F%AF%E8%8E%89.zip"
     },
     {
      "name": "雷泽",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/雷泽.zip",
      "size": 413526095,
      "sha256": "5676f32eefefda32dedd02d7b61440e1d41d59cd77758eebd0cfd78f407db10c",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E9%9B%B7%E6%B3%BD.zip"
     },
     {
      "name": "丽莎",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/丽莎.zip",
      "size": 412856579,
      "sha256": "86e3014e3fb6a4d89ca7f1b0b239fa86d750f12d0617b35e25dd01b06a2a49e3",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E4%B8%BD%E8%8E%8E.zip"
     },
     {
      "name": "罗莎莉亚",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/罗莎莉亚.zip",
      "size": 412960392,
      "sha256": "85a356c67a992a7ec74eff39f8e6ad223a4d2ccc42a96e962eef9497acd5aa64",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E7%BD%97%E8%8E%8E%E8%8E%89%E4%BA%9A.zip"
     },
     {
      "name": "米卡",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/米卡.zip",
      "size": 413078689,
      "sha256": "cbb00d653216eaa3478bb622b78a965de68c6708f6bfaff3731b76e509d106bb",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E7%B1%B3%E5%8D%A1.zip"
     },
     {
      "name": "莫娜",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/莫娜.zip",
      "size": 412886986,
      "sha256": "fed3539ff36669dbdcfe8ab7af2fa5fa9f60bd07c1a4fd0c391fa223d228238a",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E8%8E%AB%E5%A8%9C.zip"
     },
     {
      "name": "诺艾尔",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/诺艾尔.zip",
      "size": 412841944,
      "sha256": "593cdf72a5ee7708f55093cb775cb0c317b50a6bef8217e9bc19aeacd671d92d",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E8%AF%BA%E8%89%BE%E5%B0%94.zip"
     },
     {
      "name": "琴",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/琴.zip",
      "size": 412867112,
      "sha256": "fce0f4c4ea77665209711e68579bf40d4af00eabbe84ce9ae696ed7d4a9df65c",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E7%90%B4.zip"
     },
     {
      "name": "砂糖",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/砂糖.zip",
      "size": 412891360,
      "sha256": "f6a7164f976f2c0957770630a8ba9baed986051ab14b8be77d1ce6a8138d2c53",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E7%A0%82%E7%B3%96.zip"
     },
     {
      "name": "温迪",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/温迪.zip",
      "size": 412919839,
      "sha256": "993900f4e47a6a26b92b82429fe4c0f7c831a45dab2b8974c64164a9030f2d0a",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E6%B8%A9%E8%BF%AA.zip"
     },
     {
      "name": "优菈",
      "work": "原神",
      "workId": "genshin",
      "category": "蒙德城",
      "desc": "蒙德城声库",
      "path": "原神/蒙德城/优菈.zip",
      "size": 412817458,
      "sha256": "9b320afd4f685bafa62b0e17e5aa82458cff3d2bff14ad94f6895356ce816084",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E8%92%99%E5%BE%B7%E5%9F%8E%2F%E4%BC%98%E8%8F%88.zip"
     }
    ]
   },
   {
    "source": "纳塔",
    "label": "纳塔",
    "desc": "纳塔地区角色声库（上游暂未上传权重）",
    "models": [
     {
      "name": "基尼奇",
      "work": "原神",
      "workId": "genshin",
      "category": "纳塔",
      "desc": "双声线，包含基尼奇和阿乔",
      "path": "原神/纳塔/基尼奇.zip",
      "size": 134,
      "sha256": "62d8ab1ffcf9924d37539a32d3581c546619bcc9c20efdfb911a7dd5e56dffa9",
      "placeholder": true,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%BA%B3%E5%A1%94%2F%E5%9F%BA%E5%B0%BC%E5%A5%87.zip"
     },
     {
      "name": "卡齐娜",
      "work": "原神",
      "workId": "genshin",
      "category": "纳塔",
      "desc": "纳塔声库",
      "path": "原神/纳塔/卡齐娜.zip",
      "size": 134,
      "sha256": "775680d0e5d9d6e48a4d3b3563718d6cd06ce2ca7be8d3d53f09bfb2aecf9eca",
      "placeholder": true,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%BA%B3%E5%A1%94%2F%E5%8D%A1%E9%BD%90%E5%A8%9C.zip"
     },
     {
      "name": "玛拉妮",
      "work": "原神",
      "workId": "genshin",
      "category": "纳塔",
      "desc": "纳塔声库",
      "path": "原神/纳塔/玛拉妮.zip",
      "size": 134,
      "sha256": "987d5fdaf726e11386181a6d6889f4d0febd013f42d3a3654cde974ce4c93c48",
      "placeholder": true,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%BA%B3%E5%A1%94%2F%E7%8E%9B%E6%8B%89%E5%A6%AE.zip"
     },
     {
      "name": "玛薇卡",
      "work": "原神",
      "workId": "genshin",
      "category": "纳塔",
      "desc": "纳塔声库",
      "path": "原神/纳塔/玛薇卡.zip",
      "size": 134,
      "sha256": "eba0b9b2906a0015b1640b2b404909f7e29694f99900e8e1c2ac05b731ff1b9f",
      "placeholder": true,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%BA%B3%E5%A1%94%2F%E7%8E%9B%E8%96%87%E5%8D%A1.zip"
     },
     {
      "name": "恰斯卡",
      "work": "原神",
      "workId": "genshin",
      "category": "纳塔",
      "desc": "纳塔声库",
      "path": "原神/纳塔/恰斯卡.zip",
      "size": 134,
      "sha256": "3007e69ac4557400a5279795fc8ddc0f182e83611c37fee897f1dfb356d4ae2a",
      "placeholder": true,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%BA%B3%E5%A1%94%2F%E6%81%B0%E6%96%AF%E5%8D%A1.zip"
     },
     {
      "name": "茜特菈莉",
      "work": "原神",
      "workId": "genshin",
      "category": "纳塔",
      "desc": "纳塔声库",
      "path": "原神/纳塔/茜特菈莉.zip",
      "size": 134,
      "sha256": "e2a9f7f710e228e282e698f57c93f080b5928f0b77a8ba6c32b372ad425f11e5",
      "placeholder": true,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%BA%B3%E5%A1%94%2F%E8%8C%9C%E7%89%B9%E8%8F%88%E8%8E%89.zip"
     },
     {
      "name": "希诺宁",
      "work": "原神",
      "workId": "genshin",
      "category": "纳塔",
      "desc": "纳塔声库",
      "path": "原神/纳塔/希诺宁.zip",
      "size": 134,
      "sha256": "be086dee44b61f63ae69e37f4ec497f00928a903e2b4a7e2c2eb5e632b601aa3",
      "placeholder": true,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%BA%B3%E5%A1%94%2F%E5%B8%8C%E8%AF%BA%E5%AE%81.zip"
     },
     {
      "name": "伊安珊",
      "work": "原神",
      "workId": "genshin",
      "category": "纳塔",
      "desc": "纳塔声库",
      "path": "原神/纳塔/伊安珊.zip",
      "size": 134,
      "sha256": "38180b75a78e05a3b7a110c840e86e81fbe0c3c677d439b15cf4682eb1c335a4",
      "placeholder": true,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E7%BA%B3%E5%A1%94%2F%E4%BC%8A%E5%AE%89%E7%8F%8A.zip"
     }
    ]
   },
   {
    "source": "未分类",
    "label": "未分类",
    "desc": "未归入地区分类的声库",
    "models": [
     {
      "name": "阿乔",
      "work": "原神",
      "workId": "genshin",
      "category": "未分类",
      "desc": "未分类声库",
      "path": "原神/未分类/阿乔.zip",
      "size": 412413298,
      "sha256": "1596003ad0408eb939b78070b4427aceafc552c83c06a8e8fa07d2c31c51cbca",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9C%AA%E5%88%86%E7%B1%BB%2F%E9%98%BF%E4%B9%94.zip"
     },
     {
      "name": "奥兹",
      "work": "原神",
      "workId": "genshin",
      "category": "未分类",
      "desc": "未分类声库",
      "path": "原神/未分类/奥兹.zip",
      "size": 412411105,
      "sha256": "5f46613546023b42b7574b092399910d48b73e1c76d809beb1c83ced72f4744a",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9C%AA%E5%88%86%E7%B1%BB%2F%E5%A5%A5%E5%85%B9.zip"
     },
     {
      "name": "长生",
      "work": "原神",
      "workId": "genshin",
      "category": "未分类",
      "desc": "未分类声库",
      "path": "原神/未分类/长生.zip",
      "size": 412416451,
      "sha256": "e0041a835f2e4c4edcde6ef4ababa4cd7777c495c345a0579d4287e0fa14228c",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E6%9C%AA%E5%88%86%E7%B1%BB%2F%E9%95%BF%E7%94%9F.zip"
     }
    ]
   },
   {
    "source": "须弥城",
    "label": "须弥城",
    "desc": "须弥地区角色声库",
    "models": [
     {
      "name": "迪希雅",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/迪希雅.zip",
      "size": 412895191,
      "sha256": "0c9c2ef671bcba66e0718644f3fc8b5eddb8a49f675d5763223d7ed419ccb000",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E8%BF%AA%E5%B8%8C%E9%9B%85.zip"
     },
     {
      "name": "多莉",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/多莉.zip",
      "size": 413070828,
      "sha256": "3d534b07d59e29739312bb8cd6ea1fcf04770aa638e0938d4cae5a1c76809769",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E5%A4%9A%E8%8E%89.zip"
     },
     {
      "name": "珐露珊",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/珐露珊.zip",
      "size": 412970877,
      "sha256": "c2ed76cebfaae20f498cd8ae477ed5fcf072fd39ec5f96a34ca3608830f26d10",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E7%8F%90%E9%9C%B2%E7%8F%8A.zip"
     },
     {
      "name": "卡维",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/卡维.zip",
      "size": 412964708,
      "sha256": "29c4c3ce89464e7347fb95906080f0bf865bc4aa88cf7ff2c8af3a35ef11c247",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E5%8D%A1%E7%BB%B4.zip"
     },
     {
      "name": "坎蒂丝",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/坎蒂丝.zip",
      "size": 413365976,
      "sha256": "28108063e570d244f24835aa294ee753a0449d13a1d16f8de9f05734beb3772b",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E5%9D%8E%E8%92%82%E4%B8%9D.zip"
     },
     {
      "name": "柯莱",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/柯莱.zip",
      "size": 412997473,
      "sha256": "9fc8dacc4a2d33ddb5ea0064cb9edf201dc22b82c70cec394d8f5b682cd57412",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E6%9F%AF%E8%8E%B1.zip"
     },
     {
      "name": "莱依拉",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/莱依拉.zip",
      "size": 413418280,
      "sha256": "05240c1fff8d8feec2e786e63f2327a594f7e257725db158a4f5d16d46c37f8a",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E8%8E%B1%E4%BE%9D%E6%8B%89.zip"
     },
     {
      "name": "纳西妲",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/纳西妲.zip",
      "size": 413177894,
      "sha256": "5a2e75ee97f52991e42ee53627d5004f5e9a4794353f715dfb1c1beb5b492d03",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E7%BA%B3%E8%A5%BF%E5%A6%B2.zip"
     },
     {
      "name": "妮露",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/妮露.zip",
      "size": 413125784,
      "sha256": "720b528b7236ca7a6b1c4cac5090b2de2928ee2b3009672fcc5c622f95214794",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E5%A6%AE%E9%9C%B2.zip"
     },
     {
      "name": "赛诺",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/赛诺.zip",
      "size": 413078719,
      "sha256": "34b64bff6b185a1ec25af506a7271eb29f36fb0fbc694d202ce0b2901cdc6dcd",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E8%B5%9B%E8%AF%BA.zip"
     },
     {
      "name": "赛索斯",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/赛索斯.zip",
      "size": 413095854,
      "sha256": "0e5df9ca8214adda60ecb82dbdea4bbc3f2406a02b7fa09e8009a0e4e015750e",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E8%B5%9B%E7%B4%A2%E6%96%AF.zip"
     },
     {
      "name": "提纳里",
      "work": "原神",
      "workId": "genshin",
      "category": "须弥城",
      "desc": "须弥城声库",
      "path": "原神/须弥城/提纳里.zip",
      "size": 413051056,
      "sha256": "2e7c2b19079a2e73ef5011eb1fbf28d74d53838596b307d9d76cb88124137ab5",
      "placeholder": false,
      "url": "https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=%E5%8E%9F%E7%A5%9E%2F%E9%A1%BB%E5%BC%A5%E5%9F%8E%2F%E6%8F%90%E7%BA%B3%E9%87%8C.zip"
     }
    ]
   }
  ]
 }
];

/** 分组统计，供 UI 直接展示 */
const STATS = {
  "total": 171,
  "available": 163,
  "placeholder": 8,
  "works": [
    {
      "id": "starrail",
      "label": "崩坏：星穹铁道",
      "source": "星穹铁道",
      "models": 74,
      "categories": 5
    },
    {
      "id": "genshin",
      "label": "原神",
      "source": "原神",
      "models": 97,
      "categories": 8
    }
  ]
};

/** 扁平化索引：path → model，便于快速查重与下载 */
const BY_PATH = new Map();
for (const w of WORKS) for (const c of w.categories) for (const m of c.models) BY_PATH.set(m.path, m);

module.exports = { MS_REPO, WORKS, STATS, BY_PATH, msFileUrl };
