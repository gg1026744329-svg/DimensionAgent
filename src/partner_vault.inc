// This window owns every credential field. There is deliberately no HTTP or
// model operation for reading, listing, copying or updating vault entries.
class PartnerVault {
    struct Session {
        fs::path file;
        std::stop_token stop;
        HWND hwnd{};
        HFONT normal{}, title{};
        int scale=96, selected=-1;
        bool unlocked=false, creating=false, deleting=false, rotating=false, modified=false, filling=false;
        HMODULE sessionLibrary{};
        using SessionRegister=BOOL (WINAPI*)(HWND,DWORD);
        using SessionUnregister=BOOL (WINAPI*)(HWND);
        ULONGLONG touched=0, expiry=0, retry=0;
        DWORD copied=0;
        std::array<BYTE,32> key{};
        std::string salt;
        A items;
        enum {Heading=101, Hint, PassLabel, Pass, AgainLabel, Again, Unlock,
              Query, List, Add, Lock, Label, Site, UserLabel, User, SecretLabel, Secret,
              Save, Copy, Remove, Status, Help, Generate, Revert, ChangeMaster, CurrentLabel, CurrentPass, CancelChange};
        struct Sensitive {
            std::wstring value;
            ~Sensitive(){SecureZeroMemory(value.data(),value.size()*sizeof(wchar_t));}
        };
        struct Blob {
            DATA_BLOB data{};
            ~Blob(){if(data.pbData){SecureZeroMemory(data.pbData,data.cbData);LocalFree(data.pbData);}}
        };
        ~Session(){
            SecureZeroMemory(key.data(),key.size());
            if(sessionLibrary)FreeLibrary(sessionLibrary);
            if(normal)DeleteObject(normal);
            if(title)DeleteObject(title);
        }
        static void require(bool ok){if(!ok)throw std::runtime_error("vault");}
        HWND control(int id) const {return GetDlgItem(hwnd,id);}
        void label(int id,const wchar_t* text){SetWindowTextW(control(id),text);}
        void info(const wchar_t* text){label(Status,text);}
        static std::string encode(std::wstring_view value) {
            if(value.empty())return {};
            auto n=WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,value.data(),int(value.size()),nullptr,0,nullptr,nullptr);
            require(n>0);std::string s(n,0);
            require(WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,value.data(),int(value.size()),s.data(),n,nullptr,nullptr)==n);
            return s;
        }
        static std::wstring decode(const std::string& s) {
            if(s.empty())return {};
            auto n=MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,s.data(),int(s.size()),nullptr,0);
            require(n>0);std::wstring w(n,0);
            require(MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,s.data(),int(s.size()),w.data(),n)==n);
            return w;
        }
        void read(int id,std::wstring& s) {
            const auto h=control(id);
            const int len=GetWindowTextLengthW(h);
            require(len<4096);s.resize(len+1);
            require(GetWindowTextW(h,s.data(),len+1)==len);
            s.resize(len);
        }
        void clear(int id) {
            label(id,L"");
            SendMessageW(control(id),EM_EMPTYUNDOBUFFER,0,0);
        }
        std::string protect(const void* ptr,size_t len) {
            DATA_BLOB entropy{DWORD(key.size()),key.data()},in{DWORD(len),(BYTE*)ptr};
            Blob out;
            require(CryptProtectData(&in,L"DimensionAgent · Partner vault",&entropy,nullptr,nullptr,
                                     CRYPTPROTECT_UI_FORBIDDEN,&out.data)!=FALSE);
            DWORD n=0;
            const DWORD flags=CRYPT_STRING_BASE64|CRYPT_STRING_NOCRLF;
            require(CryptBinaryToStringA(out.data.pbData,out.data.cbData,flags,nullptr,&n)!=FALSE);
            std::string sealed(n,0);
            require(CryptBinaryToStringA(out.data.pbData,out.data.cbData,flags,sealed.data(),&n)!=FALSE);
            sealed.resize(n);return sealed;
        }
        void unseal(const std::string& sealed,Blob& out) {
            const DWORD flags=CRYPT_STRING_BASE64|CRYPT_STRING_STRICT;
            DWORD n=0;
            require(!sealed.empty() && CryptStringToBinaryA(sealed.data(),DWORD(sealed.size()),flags,nullptr,&n,nullptr,nullptr));
            std::vector<BYTE> bytes(n);
            require(CryptStringToBinaryA(sealed.data(),DWORD(sealed.size()),flags,bytes.data(),&n,nullptr,nullptr)!=FALSE);
            DATA_BLOB entropy{DWORD(key.size()),key.data()},in{n,bytes.data()};
            require(CryptUnprotectData(&in,nullptr,&entropy,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&out.data)!=FALSE);
        }
        void derive(Sensitive& pass) {
            BCRYPT_ALG_HANDLE alg{};
            require(BCryptOpenAlgorithmProvider(&alg,BCRYPT_SHA256_ALGORITHM,nullptr,BCRYPT_ALG_HANDLE_HMAC_FLAG)>=0);
            const auto rc=BCryptDeriveKeyPBKDF2(alg,reinterpret_cast<BYTE*>(pass.value.data()),ULONG(pass.value.size()*2),
                reinterpret_cast<BYTE*>(salt.data()),ULONG(salt.size()),600000,key.data(),ULONG(key.size()),0);
            BCryptCloseAlgorithmProvider(alg,0);require(rc>=0);
        }
        // Whole index sealed as well as the individual passwords. A stale window
        // may not overwrite a vault that was changed outside this session.
        std::string revision;
        void write(const A& next) {
            const auto raw=Json(next).dump();
            const auto payload="DV1\n"+salt+"\n"+protect(raw.data(),raw.size());
            require(payload.size()<4000000);
            if(revision.empty())require(!fs::exists(native_path(file)));
            else require(digest(read_file(file))==revision);
            auto version=digest(payload);
            atomic_write(file,payload);
            revision=std::move(version);
        }
        void expireCopy(){
            if(!copied)return;
            expiry=0;
            if(copied==GetClipboardSequenceNumber()){
                if(!OpenClipboard(hwnd))return; // Retry on a later timer tick.
                const bool ours=copied==GetClipboardSequenceNumber() && GetClipboardOwner()==hwnd;
                const bool done=!ours || EmptyClipboard();
                CloseClipboard();
                if(!done)return;
            }
            copied=0;
        }
        void copy() {
            if(selected<0)return;
            Blob pass;unseal(str(items.at(selected),"password"),pass);
            require(pass.data.cbData && pass.data.cbData%2==0 && pass.data.cbData<=4096);
            // Signal to Windows that this copy must not enter history or roam.
            const DWORD suppress=RegisterClipboardFormatW(L"ExcludeClipboardContentFromMonitorProcessing");
            const DWORD local=RegisterClipboardFormatW(L"CanUploadToCloudClipboard");
            const DWORD history=RegisterClipboardFormatW(L"CanIncludeInClipboardHistory");
            require(suppress && local && history && OpenClipboard(hwnd));
            bool ok=EmptyClipboard()!=FALSE;
            for(auto format:{suppress,local,history}){
                HGLOBAL mark=GlobalAlloc(GHND,sizeof(DWORD));
                if(!mark || !SetClipboardData(format,mark)){if(mark)GlobalFree(mark);ok=false;break;}
            }
            if(ok){
                HGLOBAL mem=GlobalAlloc(GHND,pass.data.cbData+2);
                auto* ptr=mem?GlobalLock(mem):nullptr;
                if(ptr){
                    memcpy(ptr,pass.data.pbData,pass.data.cbData);
                    GlobalUnlock(mem);
                    ok=SetClipboardData(CF_UNICODETEXT,mem)!=nullptr;
                }else ok=false;
                if(!ok && mem){if(auto* p=GlobalLock(mem)){SecureZeroMemory(p,pass.data.cbData);GlobalUnlock(mem);}GlobalFree(mem);}
            }
            copied=ok?GetClipboardSequenceNumber():0;
            CloseClipboard();require(ok);
            expiry=GetTickCount64()+30000;
            info(L"密码已复制。30 秒后清除本次复制，其他软件可能读取剪贴板。");
        }
        // The random password never passes through a renderer, clipboard,
        // HTTP request or model. Require every character class without modulo bias.
        void suggestPassword(){
            if(GetWindowTextLengthW(control(Secret))>0) {
                info(L"已输入密码。清空密码栏后可以生成新的密码。");
                return;
            }
            constexpr std::wstring_view alphabet=L"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@$%*-_=+?";
            Sensitive candidate;
            candidate.value.resize(24);
            struct Buffer {
                BYTE value[64];
                ~Buffer(){SecureZeroMemory(value,sizeof(value));}
            } bytes;
            for(;;){
                unsigned classes=0;
                size_t n=0;
                while(n<candidate.value.size()){
                    require(BCryptGenRandom(nullptr,bytes.value,sizeof(bytes.value),BCRYPT_USE_SYSTEM_PREFERRED_RNG)>=0);
                    for(auto pick:bytes.value) {
                        if(pick>=(256/alphabet.size())*alphabet.size())continue;
                        const auto c=alphabet[pick%alphabet.size()];
                        candidate.value[n++]=c;
                        classes|=c>=L'A' && c<=L'Z'?1u:c>=L'a' && c<=L'z'?2u:c>=L'0' && c<=L'9'?4u:8u;
                        if(n==candidate.value.size())break;
                    }
                }
                if(classes==15)break;
            }
            label(Secret,candidate.value.c_str());
            SendMessageW(control(Secret),EM_EMPTYUNDOBUFFER,0,0);
            info(L"已在本机生成 24 位随机密码。点击保存后可复制。");
        }
        // Verify the old passphrase against the sealed index. Rewrap all rows
        // in memory first, then atomically publish a single complete new file.
        void rotateMaster(){
            if(GetTickCount64()<retry){info(L"请稍后重试。");return;}
            Sensitive previous,next,again;
            read(CurrentPass,previous.value);read(Pass,next.value);read(Again,again.value);
            clear(CurrentPass);clear(Pass);clear(Again);
            if(next.value.size()<10 || next.value!=again.value || previous.value==next.value){
                info(L"新主密码至少 10 个字符，两次输入需一致，并与原主密码不同。");
                SetFocus(control(CurrentPass));return;
            }
            const auto bytes=read_file(file);
            require(bytes.size()>37 && digest(bytes)==revision);
            Session verifier;
            verifier.salt=salt;
            verifier.derive(previous);
            try{
                Blob temp;verifier.unseal(bytes.substr(37),temp);
            }catch(...){
                retry=GetTickCount64()+1200;
                info(L"当前主密码未通过验证，原库未更改。");
                SetFocus(control(CurrentPass));return;
            }
            Session replacement;
            replacement.file=file;
            replacement.revision=revision;
            replacement.salt=uid();
            replacement.derive(next);
            auto records=items;
            for(auto& record:records){
                Blob original;
                unseal(str(record,"password"),original);
                const auto raw=original.data.cbData;
                require(raw>0 && raw%2==0 && raw<=4096);
                auto protected_value=replacement.protect(original.data.pbData,raw);
                Blob roundtrip;
                replacement.unseal(protected_value,roundtrip);
                require(roundtrip.data.cbData==raw && memcmp(original.data.pbData,roundtrip.data.pbData,raw)==0);
                record["password"]=std::move(protected_value);
            }
            replacement.write(records);
            lock();
            info(L"主密码已更新。请使用新主密码重新解锁。");
        }
        void dirty(bool changed){
            modified=changed;
            for(int id:{Add,Query,List,ChangeMaster})EnableWindow(control(id),!changed);
            for(int id:{Copy,Remove})EnableWindow(control(id),!changed && selected>=0);
            EnableWindow(control(Revert),changed);
            if(changed)info(L"编辑中。保存或取消后再切换账号，锁定会清除未保存的内容。");
        }
        void changeMode(bool open){
            rotating=open;
            expireCopy();
            for(int id:{CurrentPass,Pass,Again})clear(id);
            layout();info(L"");
        }
        bool drawButton(DRAWITEMSTRUCT* b) {
            if(!b || b->CtlType!=ODT_BUTTON)return false;
            const int id=int(b->CtlID);
            const bool disabled=(b->itemState&ODS_DISABLED)!=0,down=(b->itemState&ODS_SELECTED)!=0;
            const bool main=id==Save || id==Unlock;
            const auto canvas=b->hDC;
            FillRect(canvas,&b->rcItem,GetSysColorBrush(COLOR_WINDOW));
            auto r=b->rcItem;
            const COLORREF bg=disabled?GetSysColor(COLOR_BTNFACE):main?GetSysColor(COLOR_HIGHLIGHT):
                down?GetSysColor(COLOR_3DSHADOW):GetSysColor(COLOR_BTNFACE);
            const auto brush=CreateSolidBrush(bg);
            const auto oldBrush=SelectObject(canvas,brush);
            const auto oldPen=SelectObject(canvas,GetStockObject(NULL_PEN));
            RoundRect(canvas,r.left,r.top,r.right,r.bottom,px(16),px(16));
            SelectObject(canvas,oldPen);SelectObject(canvas,oldBrush);DeleteObject(brush);
            auto oldFont=SelectObject(canvas,normal);
            SetTextColor(canvas,GetSysColor(disabled?COLOR_GRAYTEXT:main?COLOR_HIGHLIGHTTEXT:COLOR_BTNTEXT));
            SetBkMode(canvas,TRANSPARENT);
            wchar_t caption[44]{};
            GetWindowTextW(b->hwndItem,caption,44);
            if(down)OffsetRect(&r,0,1);
            DrawTextW(canvas,caption,-1,&r,DT_SINGLELINE|DT_CENTER|DT_VCENTER|DT_NOPREFIX);
            if(b->itemState&ODS_FOCUS){InflateRect(&r,-px(4),-px(3));DrawFocusRect(canvas,&r);}
            SelectObject(canvas,oldFont);
            return true;
        }

        void edit(int i) {
            filling=true;selected=i;deleting=false;label(Remove,L"删除");
            clear(Secret);
            label(Site,i<0?L"":decode(str(items.at(i),"site")).c_str());
            label(User,i<0?L"":decode(str(items.at(i),"account")).c_str());
            label(SecretLabel,i<0?L"密码":L"新密码   ·   留空保留原密码");
            filling=false;dirty(false);
            if(i<0)SendMessageW(control(List),LB_SETCURSEL,WPARAM(-1),0);
            info(i<0?L"填写右侧内容后保存。":L"密码保持隐藏，点击复制后可粘贴使用。");
        }
        void refresh(int focus=-1){
            const auto list=control(List);SendMessageW(list,LB_RESETCONTENT,0,0);
            if(!unlocked || rotating)return;
            std::wstring q;read(Query,q);
            for(int i=0;i<int(items.size());++i){
                auto name=decode(str(items[i],"site")+"   "+str(items[i],"account"));
                if(!q.empty() && FindNLSStringEx(LOCALE_NAME_USER_DEFAULT,FIND_FROMSTART|NORM_IGNORECASE,name.data(),int(name.size()),q.data(),int(q.size()),nullptr,nullptr,nullptr,0)<0)continue;
                const auto row=SendMessageW(list,LB_ADDSTRING,0,LPARAM(name.c_str()));
                require(row>=0);
                SendMessageW(list,LB_SETITEMDATA,row,i);
                if(focus==i)SendMessageW(list,LB_SETCURSEL,row,0);
            }
            edit(focus);
        }
        void layout(){
            const bool list=unlocked && !rotating;
            for(int id=PassLabel;id<=Unlock;++id)
                ShowWindow(control(id),!list && (creating || rotating || (id!=Again && id!=AgainLabel))?SW_SHOW:SW_HIDE);
            for(int id=Query;id<=Remove;++id)ShowWindow(control(id),list?SW_SHOW:SW_HIDE);
            for(int id:{Generate,Revert,ChangeMaster})ShowWindow(control(id),list?SW_SHOW:SW_HIDE);
            for(int id:{CurrentLabel,CurrentPass,CancelChange})ShowWindow(control(id),rotating?SW_SHOW:SW_HIDE);
            label(Heading,rotating?L"更换主密码":unlocked?L"本机密码库":creating?L"创建本机密码库":L"解锁密码库");
            label(Hint,rotating?L"请输入原主密码和两次新主密码。成功后会锁定，请妥善保管新主密码。":
                unlocked?L"搜索名称或账号。点选一条记录后可编辑或复制密码。":
                creating?L"仅限当前 Windows 账户。请设置至少 10 个字符的主密码，遗忘后无法找回。":
                         L"请输入主密码。此窗口不会将密码发送给聊天模型。");
            label(PassLabel,rotating?L"新主密码":L"主密码");
            label(AgainLabel,rotating?L"确认新主密码":L"确认主密码");
            label(Unlock,rotating?L"更新并锁定":creating?L"创建并解锁":L"解锁");
            label(Help,L"仅保存在本机    ·    闲置 2 分钟、最小化或锁屏时自动锁定");
            int y=rotating?180:creating?129:160;
            auto size=[&](int id,int top,int h){MoveWindow(control(id),px(108),px(top),px(444),px(h),TRUE);};
            size(PassLabel,y,23);size(Pass,y+24,34);size(AgainLabel,y+70,23);size(Again,y+94,34);
            MoveWindow(control(Unlock),px(rotating?240:108),px(rotating?331:creating?285:248),px(rotating?312:444),px(38),TRUE);
            SetFocus(control(rotating?CurrentPass:unlocked?Query:Pass));
        }
        void lock(){
            unlocked=false;rotating=false;deleting=false;modified=false;selected=-1;
            expireCopy();
            SecureZeroMemory(key.data(),key.size());items.clear();revision.clear();
            for(int id:{Pass,Again,CurrentPass,Secret,Query,Site,User})clear(id);
            refresh();layout();info(L"");
        }
        void unlock(){
            if(GetTickCount64()<retry){info(L"请稍后重试。");return;}
            Sensitive pass,again;
            read(Pass,pass.value);read(Again,again.value);
            clear(Pass);clear(Again);
            if(pass.value.size()<10 || (creating && pass.value!=again.value)){
                info(creating?L"主密码至少 10 个字符，两次输入需要一致。":L"未能解锁，请检查主密码。");
                SetFocus(control(Pass));return;
            }
            if(creating){
                salt=uid();derive(pass);write({});creating=false;
            }else{
                const auto bytes=read_file(file);
                require(bytes.starts_with("DV1\n") && bytes.size()>37 && bytes[36]=='\n');
                salt=bytes.substr(4,32);derive(pass);
                Blob index;unseal(bytes.substr(37),index);
                auto entries=Json::parse(std::string(reinterpret_cast<char*>(index.data.pbData),index.data.cbData));
                items=std::move(entries.as_array());
                revision=digest(bytes);
            }
            unlocked=true;touched=GetTickCount64();
            layout();refresh();SetFocus(control(items.empty()?Site:Query));
        }
        void save(){
            std::wstring name,account;Sensitive pass;read(Site,name);read(User,account);read(Secret,pass.value);
            if(name.find_first_not_of(L" \t")==name.npos || (selected<0 && pass.value.empty())){
                info(L"请填写名称和密码。");return;
            }
            auto next=items;
            auto entry=O{{"site",encode(name)},{"account",encode(account)},
                {"password",pass.value.empty()?str(items.at(selected),"password"):protect(pass.value.data(),pass.value.size()*2)}};
            const int pos=selected<0?int(next.size()):selected;
            if(selected<0)next.emplace_back(std::move(entry));else next[pos]=Json(std::move(entry));
            write(next);items.swap(next);dirty(false);clear(Query);refresh(pos);info(L"已加密保存。");
        }
        void command(int id,int event){
            if(!unlocked){if(id==Unlock && event==BN_CLICKED)unlock();return;}
            if(rotating){
                if(event==BN_CLICKED && id==CancelChange)changeMode(false);
                else if(event==BN_CLICKED && id==Unlock)rotateMaster();
                return;
            }
            if(filling)return;
            if(modified && (id==List || id==Query || id==Copy || id==Remove || id==Add || id==ChangeMaster))return;
            if(id!=Remove && deleting && (event==BN_CLICKED || event==EN_CHANGE || event==LBN_SELCHANGE)){deleting=false;label(Remove,L"删除");}
            if((id==Site || id==User || id==Secret) && event==EN_CHANGE){dirty(true);return;}
            if(id==Query && event==EN_CHANGE){refresh();return;}
            if(id==List && event==LBN_SELCHANGE){
                const auto row=SendMessageW(control(List),LB_GETCURSEL,0,0);
                if(row>=0)edit(int(SendMessageW(control(List),LB_GETITEMDATA,row,0)));
                return;
            }
            if(event!=BN_CLICKED)return;
            switch(id){
                case Lock:lock();break;
                case Generate:suggestPassword();break;
                case Revert:edit(selected);SetFocus(control(Site));break;
                case ChangeMaster:changeMode(true);break;
                case Add:edit(-1);SetFocus(control(Site));break;
                case Copy:copy();break;
                case Save:save();break;
                case Remove:
                    if(selected<0)break;
                    if(!deleting){deleting=true;label(Remove,L"确认删除");info(L"再点一次确认删除，此操作无法撤销。");break;}
                    {auto next=items;next.erase(next.begin()+selected);write(next);items.swap(next);expireCopy();refresh();info(L"已删除。");}
                    break;
            }
        }
        int px(int n)const{return MulDiv(n,scale,96);}
        void create(){
            creating=!fs::exists(native_path(file));
            SetWindowDisplayAffinity(hwnd,0x11);
            sessionLibrary=LoadLibraryExW(L"Wtsapi32.dll",nullptr,LOAD_LIBRARY_SEARCH_SYSTEM32);
            if(sessionLibrary){
                auto reg=reinterpret_cast<SessionRegister>(GetProcAddress(sessionLibrary,"WTSRegisterSessionNotification"));
                if(reg)reg(hwnd,0);
            }
            auto font=[&](int height,int weight){return CreateFontW(-px(height),0,0,0,weight,FALSE,FALSE,FALSE,DEFAULT_CHARSET,
                OUT_DEFAULT_PRECIS,CLIP_DEFAULT_PRECIS,CLEARTYPE_QUALITY,DEFAULT_PITCH,L"Microsoft YaHei UI");};
            normal=font(14,400);title=font(23,600);
            auto add=[&](int id,const wchar_t* type,const wchar_t* text,int x,int y,int w,int h,DWORD flags=0){
                const bool field=type[0]==L'E',list=type[0]==L'L',input=field||list||type[0]==L'B';
                if(type[0]==L'B')flags=BS_OWNERDRAW;
                const auto child=CreateWindowExW(field||list?WS_EX_CLIENTEDGE:0,type,text,WS_CHILD|WS_VISIBLE|flags|
                    (input?WS_TABSTOP:0)|(field?ES_AUTOHSCROLL:0),px(x),px(y),px(w),px(h),hwnd,HMENU(INT_PTR(id)),GetModuleHandleW(nullptr),nullptr);
                require(child!=nullptr);
                SendMessageW(child,WM_SETFONT,WPARAM(id==Heading?title:normal),TRUE);
                if(field){SendMessageW(child,EM_SETLIMITTEXT,id==Secret?2048:id==Pass||id==Again||id==CurrentPass?256:180,0);
                    SendMessageW(child,EM_SETMARGINS,EC_LEFTMARGIN|EC_RIGHTMARGIN,MAKELONG(px(6),px(6)));}
            };
            add(Heading,L"STATIC",L"",26,22,335,38);
            add(Hint,L"STATIC",L"",26,66,616,38);
            add(CurrentLabel,L"STATIC",L"原主密码",108,110,444,23);
            add(CurrentPass,L"EDIT",L"",108,134,444,34,ES_PASSWORD);
            add(PassLabel,L"STATIC",L"主密码",108,119,400,23);
            add(Pass,L"EDIT",L"",108,145,444,32,ES_PASSWORD);
            add(AgainLabel,L"STATIC",L"确认主密码",108,192,400,23);
            add(Again,L"EDIT",L"",108,218,444,32,ES_PASSWORD);
            add(Unlock,L"BUTTON",L"",108,282,444,38,BS_DEFPUSHBUTTON);
            add(CancelChange,L"BUTTON",L"取消",108,331,119,38);
            add(Query,L"EDIT",L"",26,109,254,31);
            SendMessageW(control(Query),0x1501,TRUE,LPARAM(L"搜索名称或账号"));
            add(List,L"LISTBOX",L"",26,151,254,171,LBS_NOTIFY|LBS_NOINTEGRALHEIGHT|WS_VSCROLL);
            add(Add,L"BUTTON",L"添加账号",26,334,254,34);
            add(ChangeMaster,L"BUTTON",L"更换主密码",405,25,115,32);
            add(Lock,L"BUTTON",L"锁定",531,25,103,32);
            add(Label,L"STATIC",L"网站或应用",309,108,196,23);
            add(Revert,L"BUTTON",L"取消编辑",541,101,93,28);
            add(Site,L"EDIT",L"",309,133,325,31);
            add(UserLabel,L"STATIC",L"账号",309,176,325,23);
            add(User,L"EDIT",L"",309,201,325,31);
            add(SecretLabel,L"STATIC",L"密码",309,244,325,23);
            add(Secret,L"EDIT",L"",309,269,220,31,ES_PASSWORD);
            add(Generate,L"BUTTON",L"随机生成",539,269,95,31);
            add(Save,L"BUTTON",L"保存",309,334,99,34,BS_DEFPUSHBUTTON);
            add(Copy,L"BUTTON",L"复制密码",418,334,111,34);
            add(Remove,L"BUTTON",L"删除",539,334,95,34);
            add(Status,L"STATIC",L"",26,391,612,41);
            add(Help,L"STATIC",L"",26,443,612,28);
            lock();require(SetTimer(hwnd,1,400,nullptr)!=0);
        }
        static LRESULT CALLBACK proc(HWND h,UINT msg,WPARAM w,LPARAM l){
            if(msg==WM_NCCREATE){
                auto* self=static_cast<Session*>(reinterpret_cast<CREATESTRUCTW*>(l)->lpCreateParams);
                self->hwnd=h;SetWindowLongPtrW(h,GWLP_USERDATA,LONG_PTR(self));
            }
            auto* s=reinterpret_cast<Session*>(GetWindowLongPtrW(h,GWLP_USERDATA));
            if(!s)return DefWindowProcW(h,msg,w,l);
            try{
                auto now=GetTickCount64();
                switch(msg){
                    case WM_COMMAND:s->command(LOWORD(w),HIWORD(w));return 0;
                    case WM_DRAWITEM:if(s->drawButton(reinterpret_cast<DRAWITEMSTRUCT*>(l)))return TRUE;break;
                    case WM_WTSSESSION_CHANGE:if(w==7 || w==4 || w==2)s->lock();return 0;
                    case WM_POWERBROADCAST:if(w==PBT_APMSUSPEND)s->lock();return TRUE;
                    case WM_SIZE:if(w==SIZE_MINIMIZED && s->control(Help))s->lock();break;
                    case WM_TIMER:
                        if(s->stop.stop_requested()){DestroyWindow(h);return 0;}
                        if(s->copied && now>=s->expiry)s->expireCopy();
                        if(now-s->touched>=120000 && (s->unlocked || GetWindowTextLengthW(s->control(Pass)) || GetWindowTextLengthW(s->control(Again))))s->lock();
                        return 0;
                    case WM_DESTROY:
                        if(s->sessionLibrary){
                            auto unreg=reinterpret_cast<SessionUnregister>(GetProcAddress(s->sessionLibrary,"WTSUnRegisterSessionNotification"));
                            if(unreg)unreg(h);
                        }
                        s->lock();PostQuitMessage(0);return 0;
                    case WM_CTLCOLORSTATIC:
                        SetBkMode(HDC(w),TRANSPARENT);return LRESULT(GetSysColorBrush(COLOR_WINDOW));
                }
            }catch(...){
                if(!s->unlocked || (msg==WM_COMMAND && LOWORD(w)==Unlock)){
                    s->lock();s->retry=GetTickCount64()+1200;
                    s->info(L"请检查主密码、Windows 账户和本机文件后重新解锁。");
                }else s->info(L"操作失败，请检查剪贴板或重新打开密码库。");
                return 0;
            }
            return DefWindowProcW(h,msg,w,l);
        }
        void run(std::promise<HWND>& ready){
            WNDCLASSW wc{};wc.hInstance=GetModuleHandleW(nullptr);wc.lpfnWndProc=proc;
            wc.lpszClassName=L"DimensionPartnerVault";wc.hCursor=LoadCursorW(nullptr,MAKEINTRESOURCEW(32512));
            wc.hbrBackground=GetSysColorBrush(COLOR_WINDOW);
            require(RegisterClassW(&wc) || GetLastError()==ERROR_CLASS_ALREADY_EXISTS);
            const DWORD style=WS_CAPTION|WS_SYSMENU|WS_MINIMIZEBOX|WS_CLIPCHILDREN;
            RECT area{};SystemParametersInfoW(SPI_GETWORKAREA,0,&area,0);
            scale=std::min({int(GetDpiForSystem()),int((area.right-area.left-30)*96/660),int((area.bottom-area.top-65)*96/478)});
            scale=std::max(scale,70);
            RECT r{0,0,px(660),px(478)};AdjustWindowRect(&r,style,FALSE);
            int width=r.right-r.left,height=r.bottom-r.top;
            require(CreateWindowExW(WS_EX_APPWINDOW,wc.lpszClassName,L"密码库 · DimensionAgent",style,
                (area.right+area.left-width)/2,(area.bottom+area.top-height)/2,width,height,nullptr,nullptr,wc.hInstance,this)!=nullptr);
            create();ShowWindow(hwnd,SW_SHOW);SetForegroundWindow(hwnd);SetFocus(control(Pass));ready.set_value(hwnd);
            MSG m{};
            while(GetMessageW(&m,nullptr,0,0)>0){
                if(m.message==WM_KEYDOWN || m.message==WM_LBUTTONDOWN || m.message==WM_MOUSEWHEEL)touched=GetTickCount64();
                if(m.message==WM_KEYDOWN && m.wParam==VK_ESCAPE){if(unlocked)lock();else DestroyWindow(hwnd);continue;}
                if(m.message==WM_KEYDOWN && m.wParam==VK_RETURN && (m.hwnd==control(Pass) || m.hwnd==control(Again) || m.hwnd==control(CurrentPass) || m.hwnd==control(Secret))){
                    if(m.hwnd==control(CurrentPass))SetFocus(control(Pass));
                    else if(m.hwnd==control(Pass) && (creating || rotating))SetFocus(control(Again));
                    else SendMessageW(control(unlocked && !rotating?Save:Unlock),BM_CLICK,0,0);
                    continue;
                }
                if(!IsDialogMessageW(hwnd,&m)){TranslateMessage(&m);DispatchMessageW(&m);}
            }
        }
    };
    std::mutex mutex;
    HWND window{};
    std::jthread thread;
public:
    void open(const fs::path& data){
        std::lock_guard guard(mutex);
        DWORD pid{};
        if(window && GetWindowThreadProcessId(window,&pid)==GetThreadId(thread.native_handle()) && pid==GetCurrentProcessId()){
            ShowWindowAsync(window,SW_RESTORE);SetForegroundWindow(window);return;
        }
        std::promise<HWND> ready;auto result=ready.get_future();
        thread=std::jthread([path=data/L"partner-vault.dv",p=std::move(ready)](std::stop_token stop)mutable{
            // Serialize instances across clients with the same data folder.
            auto handle=CreateMutexW(nullptr,TRUE,(L"Local\\DimensionPartnerVault-"+path8(digest(utf8(path))).wstring()).c_str());
            const bool locked=handle && GetLastError()!=ERROR_ALREADY_EXISTS;
            try{
                if(!locked)throw std::runtime_error("busy");
                Session session{path,stop};session.run(p);
            }catch(...){try{p.set_value(nullptr);}catch(...){}}
            if(locked)ReleaseMutex(handle);
            if(handle)CloseHandle(handle);
        });
        window=result.get();
        if(!window)throw ApiError(409,"密码库未能打开，请检查是否已有其他客户端打开了密码库。");
    }
};
