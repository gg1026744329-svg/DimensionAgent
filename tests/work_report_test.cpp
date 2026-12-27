#include "../src/work_report.hpp"
#include <iostream>

using dimension::Json;
using namespace dimension::work_report;

int main() {
    int n=0;
    auto check=[&](bool ok){++n;if(!ok)throw std::runtime_error("Work report check "+std::to_string(n));};
    auto bad=[&](Json value){
        try { (void)render(value); }
        catch(const std::invalid_argument&){check(true);return;}
        check(false);
    };
    const auto spec=Json::parse(R"({"language":"en","title":"Cost & output","category":"Site",
        "columns":["Cost","Output"],"combine":true,"totals":true,"sort":"asc",
        "ratio":{"label":"Share","numerator":"Output","denominator":"Cost","digits":2},
        "rows":[{"label":"X","values":[0.1,1]},{"label":"Y","values":[-2.4,-1.5]},
        {"label":"Zero","values":[0,0]},{"label":"X","values":[0.2,0.4]}],
        "source":"Source: budget.csv","insight":"<img src=x>","note":"Method: Weekly"})");
    const auto r=render(spec);
    const auto& t=r.summary.at("totals");
    check(t.at("Cost").as_string()=="-2.1"&&t.at("Output").as_string()=="-0.1"&&t.at("Share").as_string()=="4.76%");
    check(r.summary.at("percentagesInOrder").dump()==R"(["62.50%","—","466.67%"])");
    check(r.html.find("<script")==std::string::npos&&r.html.find("<img")==std::string::npos&&r.html.find("&lt;img src=x&gt;")!=std::string::npos);
    check(r.html.find("Source</b>budget.csv")!=std::string::npos&&r.html.find("Method</b>Weekly")!=std::string::npos);
    check(r.html.find("x=\"0.000000%\" width=\"88.888889%\"")!=std::string::npos);
    check(r.html.find("x=\"88.888889%\" width=\"11.111111%\"")!=std::string::npos);
    check(without_heading("来源表.csv",{"来源"})=="来源表.csv");
    check(without_heading("统计口径 ： 只计已完成",{"统计口径"})=="只计已完成");
    check(percent(1,32,2)=="3.13%"&&percent(-1,32,2)=="-3.13%"&&percent(3,8,0)=="38%");
    check(percent(1,0,1)=="—"&&percent(0,-1,1)=="0.0%");
    check(percent(800000000000000LL,1,2)=="80000000000000000.00%");
    for(int j=-100;j<=100;j++){
        check(scaled(Json(j/10000.),0)==j);
        check(percent(j*310,3100,1)==std::to_string(j*10)+".0%");
    }
    for(double value:{1000000001.,-1.e14,0.00001,0.00011}){
        auto copy=spec;copy.at("rows").as_array()[0].at("values").as_array()[0]=value;bad(copy);
    }
    for(auto key:{"title","category","columns","rows"}){
        auto copy=spec;copy.as_object().erase(key);bad(copy);
    }
    auto copy=spec;copy["combine"]=false;bad(copy);
    copy=spec;copy["theme"]="unknown";bad(copy);
    copy=spec;copy["sort"]="byCost";bad(copy);
    copy=spec;copy["template"]="unsupported";bad(copy);
    copy=spec;copy["highlight"]="other";bad(copy);
    copy=spec;copy.at("ratio")["numerator"]="cost";bad(copy);
    copy=spec;copy.at("ratio")["digits"]=3;bad(copy);
    copy=spec;copy.at("ratio")["digits"]=0.5;bad(copy);
    copy=spec;copy.at("rows").as_array().resize(81);bad(copy);
    copy=spec;copy.at("rows").as_array()[0]["values"]=Array{1,"2"};bad(copy);
    copy=spec;copy.at("rows").as_array()[0]["values"]=Array{1,Json{}};bad(copy);
    copy=spec;copy.at("rows").as_array()[0]["values"]=Array{1};bad(copy);
    copy=spec;copy["rows"]=Array(80,Object{{"label","A"},{"values",Array{1000000000,1000000000}}});
    check(render(copy).summary.at("totals").at("Cost").as_string()=="80000000000");
    copy["rows"]=Array{Object{{"label","A"},{"values",Array{0,0}}}};
    check(render(copy).html.find("class=\"bar\"")==std::string::npos);
    check(render(copy).summary.at("totals").at("Share").as_string()=="—");
    copy=spec;copy["highlight"]="X";
    check(!render(copy).summary.find("finding"));
    copy.as_object().erase("insight");
    const auto focused=render(copy);
    check(focused.summary.at("finding").as_string()=="X recorded 0.3 for Cost, ranked 1 of 3 from highest to lowest; Share is 466.67% (overall 4.76%).");
    check(focused.html.find(">+0.3</text>")!=std::string::npos);
    copy["highlight"]="Zero";
    check(render(copy).summary.at("finding").as_string().find("Cost is zero, so Share is undefined")!=std::string::npos);
    copy["rows"]=Array{Object{{"label","X"},{"values",Array{5,2}}},Object{{"label","<Z>"},{"values",Array{5,4}}},
        Object{{"label","Y"},{"values",Array{7,4}}},Object{{"label","T"},{"values",Array{-17,0}}}};
    copy["highlight"]="<Z>";
    const auto tied=render(copy);
    check(tied.html.find("&lt;Z&gt; recorded 5 for Cost, tied for rank 2 of 4")!=std::string::npos);
    check(tied.summary.at("finding").as_string().find("overall")==std::string::npos);
    copy["language"]="zh";copy["sort"]="input";
    check(render(copy).summary.at("finding").as_string().find("并列排第 2（共 4 项），Share为 80.00%")!=std::string::npos);
    copy.as_object().erase("ratio");copy["highlight"]="T";
    check(render(copy).summary.at("finding").as_string().find("排第 4（共 4 项），Output为 0。")!=std::string::npos);
    copy["rows"]=Array{Object{{"label","T"},{"values",Array{2,1}}}};
    check(render(copy).summary.at("finding").as_string()=="T的Cost为 2，Output为 1。");
    std::cout<<n<<" native report checks passed\n";
}
