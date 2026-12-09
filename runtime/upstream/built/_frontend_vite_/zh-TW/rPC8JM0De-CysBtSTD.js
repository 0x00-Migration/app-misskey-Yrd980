import"./rPC8JM0De-CL0JA6zr.js";var t=e=>`/notes/${e.id}`,n=(t,r)=>{let i=Object.assign({showFiles:!0,showPoll:!0,showReply:!0,showRenote:!0},r);if(t==null)return``;if(`deletedAt`in t&&t.deletedAt)return`(${"已刪除的貼文"})`;if(`isHidden`in t&&t.isHidden)return`(${"私密的貼文"})`;let a=``;return t.cw==null?a+=t.text?t.text:``:a+=t.cw,i.showFiles&&(t.files||[]).length!==0&&(a+=` (${(({n})=>(n+" 個檔案"))({n:t.files.length})})`),i.showPoll&&t.poll&&(a+=` (${"票選活動"})`),i.showReply&&t.replyId&&(t.reply?a+=`\n\nRE: ${n(t.reply)}`:a+=`

RE: ...`),i.showRenote&&t.renoteId&&(t.renote?a+=`\n\nRN: ${n(t.renote)}`:a+=`

RN: ...`),a.trim()};export{t as n,n as t};