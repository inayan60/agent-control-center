#define _POSIX_C_SOURCE 200809L
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <limits.h>

/* Fixed binary stdin: four int32 LE lengths, then root/relative/before/after UTF-8.
 * -1 means missing/deleted. All mutation is relative to held directory descriptors.
 * renameat/unlinkat operate on entries, never on a symlink's target. */
static void fail(const char *code){printf("{\"error\":\"%s\"}",code);exit(1);}
static void exact(void *buffer,size_t length){if(fread(buffer,1,length,stdin)!=length)fail("invalid_native_protocol");}
static char *read_bytes(int32_t length){if(length<0)return NULL;char *value=calloc((size_t)length+1,1);if(!value)fail("native_memory_limit");exact(value,(size_t)length);return value;}
static int directory(int parent,const char *name,int create){
  int fd=openat(parent,name,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
  if(fd<0&&errno==ENOENT&&create){if(mkdirat(parent,name,0700)!=0&&errno!=EEXIST)fail("directory_create_refused");fd=openat(parent,name,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);}
  if(fd<0)fail("link_or_directory_denied");return fd;
}
static void check(int parent,const char *leaf,const char *before,int32_t length){
  struct stat info;int fd=openat(parent,leaf,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
  if(fd<0){if(errno==ENOENT&&length<0)return;fail("proposal_stale");}
  if(length<0){close(fd);fail("proposal_stale");}
  if(fstat(fd,&info)!=0||!S_ISREG(info.st_mode)||info.st_nlink!=1||info.st_size!=length){close(fd);fail("file_identity_or_size_denied");}
  size_t position=0;char buffer[8192];ssize_t count;
  while((count=read(fd,buffer,sizeof(buffer)))>0){if(position+(size_t)count>(size_t)length||memcmp(before+position,buffer,(size_t)count)!=0){close(fd);fail("proposal_stale");}position+=(size_t)count;}
  if(count<0||position!=(size_t)length){close(fd);fail("proposal_stale");}close(fd);
}
int main(void){
  unsigned char header[16];exact(header,sizeof(header));int32_t lengths[4];
  for(int i=0;i<4;i++){uint32_t value=0;for(int byte=0;byte<4;byte++)value|=(uint32_t)header[i*4+byte]<<(8*byte);lengths[i]=(int32_t)value;}
  if(lengths[0]<1||lengths[0]>4096||lengths[1]<1||lengths[1]>4096||lengths[2]<-1||lengths[2]>1048576||lengths[3]<-1||lengths[3]>1048576)fail("invalid_native_protocol");
  char *root=read_bytes(lengths[0]),*relative=read_bytes(lengths[1]),*before=read_bytes(lengths[2]),*after=read_bytes(lengths[3]);
  if(root[0]!='/'||strlen(root)!=(size_t)lengths[0]||strlen(relative)!=(size_t)lengths[1]||relative[0]=='/'||strchr(relative,'\\'))fail("path_denied");
  /* Node capability authorizes file class; helper independently refuses credentials/arbitrary paths. */
  const char *document=relative;if(strncmp(document,".claude/",8)==0)document+=8;
  size_t n=strlen(relative);int definition=(strncmp(document,"agents/",7)==0||strncmp(document,"skills/",7)==0)&&n>=3&&strcmp(relative+n-3,".md")==0;
  if(!definition&&strcmp(relative,".claude/settings.local.json")!=0)fail("path_denied");
  int parent=open("/",O_RDONLY|O_DIRECTORY|O_CLOEXEC);if(parent<0)fail("root_unavailable");
  char *save=NULL,*segment=strtok_r(root,"/",&save);
  while(segment){if(strcmp(segment,".")==0||strcmp(segment,"..")==0)fail("path_denied");int next=directory(parent,segment,0);close(parent);parent=next;segment=strtok_r(NULL,"/",&save);}
  char *last=strrchr(relative,'/');if(!last)fail("path_denied");*last='\0';char *leaf=last+1;
  if(!*leaf||strcmp(leaf,".")==0||strcmp(leaf,"..")==0)fail("path_denied");
  save=NULL;segment=strtok_r(relative,"/",&save);
  while(segment){if(strcmp(segment,".")==0||strcmp(segment,"..")==0||(segment[0]=='.'&&strcmp(segment,".claude")!=0))fail("path_denied");int next=directory(parent,segment,1);close(parent);parent=next;segment=strtok_r(NULL,"/",&save);}
  check(parent,leaf,before,lengths[2]);
  if(lengths[3]<0){if(lengths[2]<0||unlinkat(parent,leaf,0)!=0)fail("delete_refused");struct stat info;if(fstatat(parent,leaf,&info,AT_SYMLINK_NOFOLLOW)==0||errno!=ENOENT)fail("write_verification_failed");}
  else {
    char temporary[96];int random=open("/dev/urandom",O_RDONLY|O_CLOEXEC);unsigned long long nonce=0;
    if(random<0||read(random,&nonce,sizeof(nonce))!=sizeof(nonce))fail("random_unavailable");close(random);
    snprintf(temporary,sizeof(temporary),"acc-%ld-%llx.tmp",(long)getpid(),nonce);
    int fd=openat(parent,temporary,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);if(fd<0)fail("temporary_create_refused");
    int32_t position=0;while(position<lengths[3]){ssize_t count=write(fd,after+position,(size_t)(lengths[3]-position));if(count<=0){unlinkat(parent,temporary,0);fail("temporary_write_refused");}position+=(int32_t)count;}
    if(fsync(fd)!=0){unlinkat(parent,temporary,0);fail("temporary_flush_refused");}close(fd);
    check(parent,leaf,before,lengths[2]);
    /* linkat is atomic create-if-absent. renameat replaces the entry without following it. */
    int result=lengths[2]<0?linkat(parent,temporary,parent,leaf,0):renameat(parent,temporary,parent,leaf);
    if(result!=0){unlinkat(parent,temporary,0);fail("atomic_rename_refused");}
    if(lengths[2]<0&&unlinkat(parent,temporary,0)!=0)fail("temporary_cleanup_refused");
    check(parent,leaf,after,lengths[3]);
  }
  if(fsync(parent)!=0)fail("directory_flush_refused");close(parent);free(root);free(relative);free(before);free(after);printf("{\"ok\":true}");return 0;
}
