// Work project tests can consume files which the model never opened. Take
// a bounded local inventory after approval and again on submission. Neither
// code nor these private receipts are sent to the provider. No command in
// a manifest, source file or old receipt is executed by this scanner.
struct ProjectCheckSuite {
    const fs::path& root;
    std::string directory;
    const std::string& id;
    std::stop_token stop;
    bool limited=false;
    size_t entries=0,remaining=8u*1024u*1024u;
    std::set<std::string> queued;
    std::deque<std::string> pending;
    O versions;
    // A nested runner may explicitly consume a project file in a parent
    // directory. Only compare the lexical name to ALREADY observed input
    // receipts. Never read or enqueue a parent path from a test script.
    std::set<std::string> referenced_inputs;
    void reference(const fs::path& input) {
        if (directory.empty() || input.empty() || input.has_root_path() || referenced_inputs.size()>=384)return;
        const auto relative=input.lexically_normal();
        if(relative.empty() || *relative.begin()!="..")return;
        const auto local=(path8(directory)/relative).lexically_normal();
        if(local.empty() || local.has_root_path())return;
        for(const auto& segment:local) {
            const auto part=utf8(segment);
            if(part.empty() || part.front()=='.' || part.find_first_of(":%$*?<>|\"\r\n")!=part.npos ||
                part.find('\0')!=part.npos)return;
        }
        const auto name=utf8(local);
        if(name.size()<=512)referenced_inputs.insert(utf8(root/local));
    }

    static bool enabled(const std::string& check) {
        return check_identity::package(check) || check=="jest" || check.starts_with("node-test") ||
            check=="pytest" || check.starts_with("unittest") || check=="go-test" || check=="cargo-test";
    }
    static bool script(std::string_view ext) {
        return ext==".js" || ext==".cjs" || ext==".mjs" || ext==".ts" ||
            ext==".cts" || ext==".mts" || ext==".tsx" || ext==".jsx";
    }

    // Keep resolution inside the declared check directory. Skip hidden
    // directories, packages, credential files, URLs and shell expansions.
    void enqueue(const fs::path& input,bool data=false) {
        if (input.empty() || input.has_root_path()) return;
        const auto path=input.lexically_normal();
        auto ext=utf8(path.extension());
        if (data) {
            std::transform(ext.begin(),ext.end(),ext.begin(),[](unsigned char c){return static_cast<char>(std::tolower(c));});
            if (ext!=".json" && ext!=".csv" && ext!=".tsv" && ext!=".sql" && ext!=".txt" &&
                ext!=".toml" && ext!=".yaml" && ext!=".yml") return;
        } else if (!script(ext) && ext!=".json" && ext!=".py" && ext!=".go" && ext!=".rs") return;
        const auto name=utf8(path);
        if (name.size()>512 || name.find('\0')!=name.npos || name.find_first_of(":%$*?<>|\"\r\n")!=name.npos) return;
        for (const auto& part:path) {
            auto key=utf8(part);
            std::transform(key.begin(),key.end(),key.begin(),[](unsigned char c){return static_cast<char>(std::tolower(c));});
            if (key.empty() || key.front()=='.' || key=="node_modules" || key=="vendor" ||
                key=="__pycache__" || key=="credentials.json" || key=="secrets.json") return;
            if (data && (key.find("secret")!=key.npos || key.find("credential")!=key.npos ||
                key.find("password")!=key.npos || key.find("token")!=key.npos || key=="private")) return;
        }
        if (queued.size()>=768) { limited=true;return; }
        if (queued.insert(name).second) pending.push_back(name);
    }

    // Discover test runners' normal entry points. Include file names in
    // the digest so that adding a test invalidates a previous success too.
    void discover(const fs::path& dir={},unsigned depth=0) {
        if (depth>12 || entries>=4096) {limited=true;return;}
        const bool python=id=="pytest" || id.starts_with("unittest");
        const bool go=id=="go-test",rust=id=="cargo-test";
        std::vector<fs::path> children,files;
        try {
            const auto base=confined(root,dir.empty()&&!directory.empty()?
                directory.substr(0,directory.size()-1):directory+utf8(dir),true);
            std::error_code ec;
            for (fs::directory_iterator it(native_path(base),ec),end;it!=end && !ec;it.increment(ec)) {
                if (stop.stop_requested()) return;
                if (++entries>4096) {limited=true;break;}
                auto part=it->path().filename();
                const auto file=utf8(part);
                if (file.empty() || file.front()=='.') continue;
                const auto attr=GetFileAttributesW(it->path().c_str());
                if (attr==INVALID_FILE_ATTRIBUTES || (attr&FILE_ATTRIBUTE_REPARSE_POINT)) continue;
                if (attr&FILE_ATTRIBUTE_DIRECTORY) {
                    if (file=="node_modules" || file=="vendor" || file=="__pycache__" || file=="target" ||
                        file=="dist" || file=="build" || file=="coverage") continue;
                    if (depth || file=="test" || file=="tests" || file=="__tests__" || file=="spec" ||
                        (rust && file=="src") || go) children.push_back(dir/part);
                    continue;
                }
                const auto ext=utf8(part.extension());
                const auto stem=utf8(part.stem());
                const bool selected=python ? ext==".py" && (depth || file.starts_with("test") || stem.ends_with("_test") || stem=="conftest") :
                    go ? file.ends_with("_test.go") : rust ? ext==".rs" :
                    script(ext) && (depth || stem=="test" || stem.ends_with(".test") || stem.ends_with(".spec"));
                if (selected) files.push_back(dir/part);
            }
            if (ec) limited=true;
        } catch(const std::exception&) { limited=true;return; }
        std::sort(files.begin(),files.end());
        for (const auto& f:files) enqueue(f);
        std::sort(children.begin(),children.end());
        for (const auto& child:children) {
            if (stop.stop_requested() || entries>=4096) break;
            discover(child,depth+1);
        }
    }

    void declared(std::string_view bytes) {
        if (bytes.starts_with("\xef\xbb\xbf")) bytes.remove_prefix(3);
        const auto pkg=Json::parse(bytes);
        const auto scripts=obj(pkg,"scripts");
        for (const auto& command:{"pre"+id,id,"post"+id}) {
            auto line=str(scripts,command.c_str());
            if (line.size()>8192) {limited=true;continue;}
            // Literal filenames only. A path ending in a script extension
            // does not confer permission to execute it here.
            const std::string_view delimiters=" \r\n\t;&|";
            for (size_t i=0;i<line.size();) {
                auto begin=line.find_first_not_of(delimiters,i);
                if (begin==line.npos) break;
                const auto quote=line[begin];
                const bool quoted=quote=='"' || quote=='\'';
                if (quoted) ++begin;
                const auto end=quoted?line.find(quote,begin):line.find_first_of(delimiters,begin);
                if (quoted && end==line.npos) {limited=true;break;}
                const auto token=line.substr(begin,end-begin);
                if (!token.starts_with('-') && script(utf8(path8(token).extension()))) enqueue(path8(token));
                i=quoted?end+1:end;
            }
        }
    }

    // Conservative first-party import hints. No evaluation of JS or
    // resolution of package exports, templates or arbitrary filesystem calls.
    void imports(std::string_view bytes,const fs::path& parent) {
        for (size_t i=0;i<bytes.size();) {
            const auto start=bytes.find_first_of("\"'",i);
            if (start==bytes.npos) return;
            i=start+1;
            if (bytes.substr(i,2)!="./" && bytes.substr(i,3)!="../") continue;
            auto prefix=bytes.substr(start>48?start-48:0,std::min<size_t>(48,start));
            const auto trim=[&]{while(!prefix.empty() && (prefix.back()==' ' || prefix.back()=='\t' ||
                prefix.back()=='\r' || prefix.back()=='\n')) prefix.remove_suffix(1);};
            trim();
            if (prefix.ends_with('(')) {prefix.remove_suffix(1);trim();}
            if (!prefix.ends_with("require") && !prefix.ends_with("import") && !prefix.ends_with("from")) continue;
            const auto close=bytes.substr(i,513).find(bytes[start]);
            if (close==bytes.npos) continue;
            const auto spec=bytes.substr(i,close);
            if (spec.find_first_of("\\\r\n")!=spec.npos || spec.find('\0')!=spec.npos) continue;
            const auto local=parent/path8(std::string(spec));
            if (local.has_extension()) enqueue(local);
            else {
                for (const auto* ext:{".js",".json",".ts",".tsx"}) enqueue(fs::path(local).concat(ext));
                enqueue(local/"index.js");
            }
            i+=close+1;
        }
    }
    // Optional packages and imported symbols are usually not project files.
    // Cache bounded existence probes separately from the file/digest budget.
    std::map<fs::path,DWORD> python_paths;
    bool python_exists(const fs::path& path,bool folder) {
        auto it=python_paths.find(path);
        if (it==python_paths.end()) {
            if (python_paths.size()>=4096 || stop.stop_requested()) {limited=true;return false;}
            DWORD attributes=INVALID_FILE_ATTRIBUTES;
            try {
                auto leaf=utf8(path.filename());
                std::transform(leaf.begin(),leaf.end(),leaf.begin(),[](unsigned char c){return static_cast<char>(std::tolower(c));});
                if (leaf.empty() || leaf.front()=='.' || leaf=="node_modules" || leaf=="vendor" || leaf=="__pycache__") return false;
                auto local=confined(root,directory+utf8(path));
                attributes=GetFileAttributesW(native_path(local).c_str());
                if (attributes==INVALID_FILE_ATTRIBUTES) {
                    const auto error=GetLastError();
                    if (error!=ERROR_FILE_NOT_FOUND && error!=ERROR_PATH_NOT_FOUND) limited=true;
                }
            } catch(const std::exception&) {limited=true;}
            it=python_paths.emplace(path,attributes).first;
        }
        const auto attrs=it->second;
        return attrs!=INVALID_FILE_ATTRIBUTES && !(attrs&FILE_ATTRIBUTE_REPARSE_POINT) &&
            static_cast<bool>(attrs&FILE_ATTRIBUTE_DIRECTORY)==folder;
    }

    // Follow local Python modules without loading them. Every candidate still
    // goes through enqueue(), confined() and the normal snapshot limits.
    void python_statement(const std::vector<std::string_view>& tokens,const fs::path& parent) {
        if (tokens.size()<2) return;
        size_t i=0;
        const auto take=[&](std::string_view value) {
            if (i==tokens.size() || tokens[i]!=value) return false;
            ++i;return true;
        };
        const auto identifier=[&]() {
            if (i==tokens.size()) return false;
            const auto c=static_cast<unsigned char>(tokens[i][0]);
            return c=='_' || std::isalpha(c) || c>=128;
        };
        const auto dotted=[&](fs::path& name) {
            if (!identifier()) return false;
            do {
                name/=path8(std::string(tokens[i++]));
                if (!take(".")) return true;
            } while (identifier());
            return false;
        };
        const bool from=take("from");
        fs::path base;
        const bool relative=from && take(".");
        if (relative) {
            base=parent;
            while (take(".")) {
                if (base.empty()) return;
                base=base.parent_path();
            }
        }
        // Both flat and src layouts are common. For explicit relative imports,
        // stay in the importing package. Include package initializers, even
        // when only one of the submodules was named.
        const auto track=[&](const fs::path& name) {
            if (name.empty() || name.native().size()>512) {
                limited=true;return;
            }
            const auto local=[&](const fs::path& root_dir) {
                auto dir=root_dir;
                for (auto part=name.begin();part!=name.end();++part) {
                    dir/=*part;
                    if (std::next(part)==name.end()) {
                        const auto module=fs::path(dir).concat(".py");
                        if (python_exists(module,false)) enqueue(module);
                    }
                    if (!python_exists(dir,true)) return;
                    const auto init=dir/"__init__.py";
                    if (python_exists(init,false)) enqueue(init);
                }
            };
            local({});
            if (!relative && *name.begin()!="src" && python_exists("src",true)) local("src");
        };
        if (from && !(relative && i<tokens.size() && tokens[i]=="import")) {
            if (!dotted(base)) return;
            track(base);
        }
        if (!take("import")) return;
        if (from) take("(");
        do {
            fs::path name=base;
            if (!dotted(name)) return;
            track(name);
            if (take("as")) {
                if (!identifier()) return;
                ++i;
            }
        } while (take(",") && !stop.stop_requested());
    }

    void python_imports(std::string_view bytes,const fs::path& parent) {
        if (bytes.starts_with("\xef\xbb\xbf")) bytes.remove_prefix(3);
        if (bytes.find("import")==bytes.npos) return;
        std::vector<std::string_view> tokens;
        int depth=0;
        bool first=true;
        const auto finish=[&] {
            if (!tokens.empty()) python_statement(tokens,parent);
            tokens.clear();
            first=true;
        };
        // Only import statements are tokenized. Skip comments, docstrings,
        // quoted examples, and newlines inside parentheses or line joins.
        for (size_t i=0;i<bytes.size();) {
            if (stop.stop_requested()) return;
            const auto start=i;
            const unsigned char c=bytes[i++];
            if (c=='#') {
                i=bytes.find_first_of("\r\n",i);
                if (i==bytes.npos) break;
                continue;
            }
            if (c=='\\' && i<bytes.size() && (bytes[i]=='\r'||bytes[i]=='\n')) {
                if (bytes[i]=='\r') ++i;
                if (i<bytes.size() && bytes[i]=='\n') ++i;
                continue;
            }
            if (!depth && (c=='\r'||c=='\n'||c==';'||c==':')) {finish();continue;}
            if (std::isspace(c)) continue;
            if (c=='\'' || c=='"') {
                const size_t width=bytes.substr(i,2)==std::string(2,static_cast<char>(c))?3:1;
                const auto quote=bytes.substr(start,width);
                i=start+width;
                while (i<bytes.size()) {
                    if (bytes.substr(i,width)==quote) {i+=width;break;}
                    if (bytes[i++]=='\\' && i<bytes.size()) ++i;
                }
                first=false;continue;
            }
            if (c=='(' || c=='[' || c=='{') ++depth;
            if (depth && (c==')' || c==']' || c=='}')) --depth;
            if (std::isalnum(c) || c=='_' || c>=128) {
                while (i<bytes.size()) {
                    const auto n=static_cast<unsigned char>(bytes[i]);
                    if (!(std::isalnum(n) || n=='_' || n>=128)) break;
                    ++i;
                }
            }
            const auto word=bytes.substr(start,i-start);
            if (!tokens.empty() || (first && (word=="from" || word=="import"))) {
                if (tokens.size()<1024) tokens.push_back(word);
                else limited=true;
            }
            first=false;
        }
        finish();
    }
    // Test data is often loaded through filesystem APIs rather than imports.
    // Recognize only literal read expressions. Never execute project code
    // here, expand variables, follow links or crawl an entire data folder.
    struct FileReadCursor {
        std::string_view bytes;
        bool py;
        using View=std::string_view;
        struct Token { View word; bool literal=false; };
        Token next() {
            while (!bytes.empty()) {
                const auto c=bytes.front();
                if (std::isspace(static_cast<unsigned char>(c))) {bytes.remove_prefix(1);continue;}
                if (py?c=='#':bytes.starts_with("//")) {
                    bytes=bytes.substr(std::min(bytes.size(),bytes.find_first_of("\n\r")));
                    continue;
                }
                if (!py && bytes.starts_with("/*")) {
                    const auto end=bytes.find("*/",2);
                    bytes=end==View::npos?View{}:bytes.substr(end+2);
                    continue;
                }
                if (c=='\'' || c=='"' || (!py && c=='`')) {
                    const auto width=py && bytes.size()>=3 && bytes[1]==c && bytes[2]==c?3u:1u;
                    auto quote=bytes.substr(0,width);
                    bytes.remove_prefix(width);
                    bool plain=width==1;
                    const auto start=bytes;
                    while (!bytes.empty()) {
                        if (bytes.starts_with(quote)) {
                            const auto value=start.substr(0,start.size()-bytes.size());
                            bytes.remove_prefix(width);
                            if (!plain || (c=='`' && value.find("${")!=View::npos)) return {"?"};
                            return {value,true};
                        }
                        if (bytes.front()=='\\') {
                            plain=false;
                            bytes.remove_prefix(std::min<size_t>(2,bytes.size()));
                        } else bytes.remove_prefix(1);
                    }
                    return {"?"};
                }
                const auto identifier=[](unsigned char ch){return std::isalnum(ch)||ch=='_'||ch=='$'||ch>=128;};
                size_t n=1;
                if (identifier(c)) while (n<bytes.size() && identifier(bytes[n])) ++n;
                auto word=bytes.substr(0,n);
                bytes.remove_prefix(n);
                return {word};
            }
            return {};
        }
        bool take(View value) {
            const auto saved=bytes;
            const auto token=next();
            if (!token.literal && token.word==value) return true;
            bytes=saved;
            return false;
        }
        bool part(fs::path& out) {
            auto t=next();
            if (!t.literal || t.word.empty() || t.word.size()>512 || t.word.find_first_of("\\:\n\r")!=View::npos ||
                t.word.find('\0')!=View::npos) return false;
            auto piece=path8(std::string(t.word));
            if (piece.has_root_path()) return false;
            out/=piece;
            return true;
        }
        bool parts(fs::path& out) {
            do { if (!part(out)) return false; } while(take(","));
            return take(")");
        }
        bool read_mode() {
            if (take(")")) return true;
            if (take("mode") && !take("=")) return false;
            const auto mode=next();
            if (mode.literal) return mode.word=="r" || mode.word=="rt" || mode.word=="rb";
            return !mode.literal && (mode.word=="encoding" || mode.word=="errors" || mode.word=="newline") && take("=");
        }
        using Names=std::map<View,fs::path>;
        bool argument(const Names& names,fs::path& out) {
            const auto prev=bytes;
            const auto t=next();
            if (t.literal) {bytes=prev;return part(out);}
            auto pos=names.find(t.word);
            if (pos==names.end()) return false;
            out=pos->second;
            return true;
        }
        bool pathname(const fs::path& parent,fs::path& out) {
            if (!take("(")) return false;
            if (take("__file__")) {
                if (!take(")") || !take(".")) return false;
                if (take("resolve") && !(take("(")&&take(")")&&take("."))) return false;
                if (!take("parent")) return false;
                out=parent;
            } else if (!parts(out)) return false;
            while (take("/")) if (!part(out)) return false;
            return true;
        }
        bool python(View word,const fs::path& parent,const Names& names,fs::path& out) {
            if (word=="open") {
                if (!take("(") || (take("file") && !take("="))) return false;
                return argument(names,out) && (take(")") || (take(",") && read_mode()));
            }
            if (word=="Path") {
                if (!pathname(parent,out)) return false;
                take(")");
            } else {
                const auto pos=names.find(word);
                if (pos==names.end()) return false;
                out=pos->second;
            }
            if (!take(".")) return false;
            if (take("read_text") || take("read_bytes")) return take("(");
            return take("open") && take("(") && read_mode();
        }
        bool js_path(const fs::path& parent,const Names& names,fs::path& out) {
            if (take("new")) {
                out=parent;
                return take("URL") && take("(") && part(out) && take(",") && take("import") &&
                    take(".") && take("meta") && take(".") && take("url") && take(")");
            }
            if (names.contains("path")) {
                const auto saved=bytes;
                if (take("path") && !take(".")) {out=names.at("path");return true;}
                bytes=saved;
            }
            if (take("path")) {
                if (!take(".") || !(take("join") || take("resolve")) || !take("(")) return false;
                if (take("__dirname")) {
                    if (!take(",")) return false;
                    out=parent;
                }
                return parts(out);
            }
            return argument(names,out);
        }
        bool javascript(const fs::path& parent,const Names& names,fs::path& out) {
            return take("(") && js_path(parent,names,out) && (take(",") || take(")"));
        }

        // Track simple local path bindings, never a partial expression.
        // Seeing an assignment alone does not make its value a dependency.
        void binding(View word,const fs::path& parent,Names& names,bool complete) {
            if (!py) {
                if (word!="const") return;
                const auto name=next();
                if (name.literal) return;
                word=name.word;
            }
            if (word.empty() || word.size()>80 ||
                (!std::isalpha(static_cast<unsigned char>(word.front())) && word.front()!='_') ||
                !take("=") || bytes.starts_with("=")) return;
            names.erase(word);
            if (names.size()>=96) return;
            fs::path value;
            const bool resolved=py?(take("Path")?pathname(parent,value):part(value)):js_path(parent,{},value);
            if (!resolved || value.empty() || value.native().size()>512) return;
            const auto next_char=bytes.find_first_not_of(" \t");
            if (next_char==View::npos ? complete : bytes[next_char]==';' || (py && bytes[next_char]=='#') ||
                bytes[next_char]=='\r' || bytes[next_char]=='\n') names.emplace(word,std::move(value));
        }
    };
    void data_reads(std::string_view bytes,const fs::path& parent,bool python) {
        if (python ? bytes.find("Path")==bytes.npos && bytes.find("open")==bytes.npos :
                     bytes.find("readFile")==bytes.npos && (directory.empty() || bytes.find("../")==bytes.npos)) return;
        FileReadCursor scan{bytes,python};
        FileReadCursor::Names names;
        while (!scan.bytes.empty() && !stop.stop_requested()) {
            const auto t=scan.next();
            if (t.literal || t.word.empty()) continue;
            if (python || t.word=="const") {
                FileReadCursor assignment{scan.bytes.substr(0,1024),python};
                assignment.binding(t.word,parent,names,scan.bytes.size()<=1024);
            }
            if (!python && !directory.empty() && (t.word=="from" || t.word=="require" || t.word=="import")) {
                FileReadCursor source{scan.bytes.substr(0,1024),false};
                const auto enclosed=source.take("(");
                fs::path path;
                if ((enclosed || t.word!="require") && source.part(path) && (!enclosed || source.take(")")))
                    reference(parent/path);
            }
            if (python ? t.word!="Path" && t.word!="open" && !names.contains(t.word) :
                         t.word!="readFile" && t.word!="readFileSync") continue;
            FileReadCursor probe{scan.bytes.substr(0,1024),python};
            fs::path file;
            if (python ? probe.python(t.word,parent,names,file) : probe.javascript(parent,names,file)) {
                reference(file);
                enqueue(file,true);
            }
        }
    }

    void consume() {
        while (!pending.empty() && !stop.stop_requested()) {
            if (versions.size()>=384) {limited=true;break;}
            auto name=std::move(pending.front());pending.pop_front();
            try {
                const auto file=confined(root,directory+name);
                std::error_code ec;
                if (!fs::is_regular_file(native_path(file),ec)) {
                    if (ec && ec!=std::errc::no_such_file_or_directory) limited=true;
                    continue;
                }
                const auto size=fs::file_size(native_path(file),ec);
                if (ec || size>remaining || size>delivery_digest_file_limit) {limited=true;continue;}
                const auto bytes=read_file(file,std::min(remaining,delivery_digest_file_limit));
                remaining-=bytes.size();
                versions[name]=digest(bytes);
                if (name=="package.json" && check_identity::package(id)) declared(bytes);
                else if (script(utf8(file.extension())) || file.extension()==".py") {
                    const auto parent=path8(name).parent_path();
                    const auto py=file.extension()==".py";
                    if (py) python_imports(bytes,parent);
                    else imports(bytes,parent);
                    data_reads(bytes,parent,py);
                }
            } catch (const std::exception&) {limited=true;}
        }
    }
    Json snapshot() {
        if (directory=="." || directory=="./") directory.clear();
        if (!directory.empty()) directory+="/";
        // Resolve the declared entry and its literal imports first. A
        // large test directory cannot displace a known direct dependency.
        if (check_identity::package(id)) {
            enqueue("package.json");
            consume();
        }
        // A linter or build can have its own entry points and configuration.
        // Do not also depend on unrelated unit test files for these scripts.
        if (id=="test" || !check_identity::package(id)) discover();
        consume();
        O sample;
        size_t space=12288;
        for (const auto& [name,hash]:versions) {
            if (name.size()+72>space) break;
            space-=name.size()+72;
            sample.emplace(name,hash);
        }
        return O{{"version",1},{"id",id},{"directory",directory},{"checkSuite",true},
            {"checkInput",true},{"root",utf8(root)},{"scope","project"},{"members",std::move(sample)},
            {"count",static_cast<int>(versions.size())},{"limited",limited},{"sha256",digest(Json(versions).dump())}};
    }
};

std::string compare_check_suite(const fs::path& root,const Json& proof,std::stop_token stop) {
    auto dir=str(proof,"directory");
    if (dir.ends_with('/')) dir.pop_back();
    const auto id=str(proof,"id");
    if (!ProjectCheckSuite::enabled(id) || num(proof,"version")!=1) return "当前项目测试集合需要重新核验。";
    const auto now=ProjectCheckSuite{root,dir,id,stop}.snapshot();
    if (stop.stop_requested()) return "交付核验已中断。";
    if (str(now,"sha256")==str(proof,"sha256") && flag(now,"limited")==flag(proof,"limited")) return {};
    auto before=obj(proof,"members"),after=obj(now,"members");
    for (const auto& [name,hash]:before.as_object()) {
        if (str(after,name)!=hash.as_string() && (after.find(name) || num(now,"count")==double(after.as_object().size())))
            return "测试入口或依赖「"+text_preview(str(proof,"directory")+name,200)+"」已变化或被移除。";
    }
    if (num(proof,"count")==double(before.as_object().size()))
        for (const auto& [name,hash]:after.as_object()) if (!before.find(name))
            return "测试集合出现新文件「"+text_preview(str(proof,"directory")+name,200)+"」。";
    return "项目测试集合或其本地依赖已发生变化，请核实最新测试结果。";
}
