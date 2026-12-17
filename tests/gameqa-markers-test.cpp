#include "gameqa_markers.hpp"
#include <iostream>
#include <stdexcept>
#include <set>
using gameqa::MarkerKeys;
int main(){
    int assertions=0;
    auto check=[&](bool ok,const char* message){++assertions;if(!ok)throw std::runtime_error(message);};
    MarkerKeys keys;
    std::set<int> unique;
    for(int i=0;i<20;i++){
        const auto at=i*1800LL;
        auto a=keys.press(at);
        check(!a.priority&&unique.insert(a.marker.id).second&&a.marker.at==at,"single");
        check(!keys.sample(at+40,false)&&!keys.down(),"release");
        auto b=keys.press(at+600);
        keys.sample(at+650,false);
        auto again=keys.press(at+740);
        check(!b.priority&&unique.insert(b.marker.id).second&&again.priority&&again.marker.id==b.marker.id&&again.marker.at==at+600,"double");
        check(!keys.down()&&!keys.sample(at+1190,true),"second press cannot start dictation");
        auto c=keys.press(at+1200);
        check(!c.priority&&unique.insert(c.marker.id).second,"long");
        check(!keys.sample(at+1649,true),"early");
        auto hold=keys.sample(at+1650,true);
        check(hold.id==c.marker.id&&hold.at==at+1200,"hold");
        check(!keys.sample(at+1710,true),"no repeat");
        keys.sample(at+1750,false);
    }
    check(unique.size()==60,"60 unique events");
    keys.reset();
    auto first=keys.press(40000);
    check(keys.press(40359).priority,"359 double");
    check(!keys.press(40360).priority&&!keys.press(40720).priority,"360 separate");
    keys.reset();keys.press(41000);keys.reset();
    check(!keys.down()&&!keys.sample(41500,true),"focus loss cancels hold");
    keys.press(41600);keys.reset();
    check(!keys.press(41650).priority,"refocus never upgrades an old mark");
    auto extra=keys.separate(41650);
    check(extra.id!=first.marker.id&&extra.id!=keys.sample(42100,true).id,"same timestamp other command");
    keys.reset();keys.press(43000);
    check(!keys.sample(43449,false)&&!keys.sample(44000,true),"release cancels");
    check(MarkerKeys::queuedAt(600,10,0xfffffff0u)==574,"wrap");
    check(MarkerKeys::queuedAt(33,5000,4910)==0,"before start");
    check(MarkerKeys::queuedAt(1000000,1270,1210)==999940,"backlogged message");
    std::cout<<"PASS "<<assertions<<" marker checks, 20 single / 20 double / 20 long\n";
}
