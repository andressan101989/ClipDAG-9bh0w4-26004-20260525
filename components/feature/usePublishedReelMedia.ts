import { useEffect,useState } from 'react';
import { getPublishedReelPlayback,isPublishedReelLocator,isPublishedReelLocatorPath,PublishedReelPlaybackTransientError,type PublishedReelGrant } from '@/services/publishedReelPlayback';

type BoundGrant = { postId:string; viewerId:string; locator:string; grant:PublishedReelGrant };

/** Existing public HLS and image paths are untouched. A Reel with the special
 * persisted locator may only use a short-lived signed grant tied to its active
 * viewer, including an authorized follower viewing a private profile. */
export function usePublishedReelMedia(locator:string,postId:string,viewerId:string,isActive:boolean) {
  const [bound,setBound]=useState<BoundGrant|null>(null);
  const scheduled=isPublishedReelLocatorPath(locator);
  useEffect(()=>{
    let mounted=true;
    let refreshTimer:ReturnType<typeof setTimeout>|undefined;
    let expiryTimer:ReturnType<typeof setTimeout>|undefined;
    const retryDelays=[1_000,3_000,5_000];
    let failures=0;
    let expiresAt=0;
    const clearGrant=()=>{
      if(expiryTimer!==undefined)clearTimeout(expiryTimer);
      expiryTimer=undefined;
      expiresAt=0;
      setBound(null);
    };
    setBound(null);
    if(isActive&&viewerId&&isPublishedReelLocator(locator,postId)) {
      const load=async()=>{
        try {
          const grant=await getPublishedReelPlayback(postId,viewerId);
          if(!mounted)return;
          if(expiryTimer!==undefined)clearTimeout(expiryTimer);
          expiresAt=Date.parse(grant.expiresAt);
          const remaining=expiresAt-Date.now();
          if(remaining<=0){clearGrant();return;}
          setBound({postId,viewerId,locator,grant});
          failures=0;
          // Expire independently of a failed or still-pending refresh.
          expiryTimer=setTimeout(clearGrant,remaining);
          refreshTimer=setTimeout(()=>void load(),Math.max(1_000,remaining-30_000));
        } catch(error) {
          if(!mounted)return;
          if(!(error instanceof PublishedReelPlaybackTransientError)) {
            clearGrant();
            return;
          }
          if(expiresAt<=Date.now())clearGrant();
          const delay=retryDelays[failures++];
          if(delay!==undefined)refreshTimer=setTimeout(()=>void load(),delay);
        }
      };
      void load();
    }
    return ()=>{
      mounted=false;
      if(refreshTimer!==undefined)clearTimeout(refreshTimer);
      if(expiryTimer!==undefined)clearTimeout(expiryTimer);
    };
  },[isActive,locator,postId,viewerId]);

  const grant=isActive&&bound?.postId===postId&&bound.viewerId===viewerId&&bound.locator===locator
    &&Date.parse(bound.grant.expiresAt)>Date.now()?bound.grant:null;
  return {scheduled,grant};
}
